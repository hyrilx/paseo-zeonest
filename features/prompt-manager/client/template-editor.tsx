import { useEffect, useMemo, useState, type RefObject } from "react";
import {
  StyleSheet,
  Text,
  View,
  type ScrollView as NativeScrollView,
  type TextInput as NativeTextInput,
} from "react-native";
import { ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { PromptManagerPreferences } from "../shared/settings";
import {
  findTemplateTokenRanges,
  type TemplateSelection,
} from "../shared/template";
import type { PlaceholderSwatch, ThemeColors } from "./ui";

export type EditorFontSizePreset = PromptManagerPreferences["editorFontSize"];

export interface TemplateTypographySpec {
  fontSize: number;
  lineHeight: number;
  fontWeight: "400" | "500";
  tokenShadowWidth: number;
  compactUnitsPerLine: number;
  wideUnitsPerLine: number;
}

export const TEMPLATE_TYPOGRAPHY_PRESETS: Record<EditorFontSizePreset, TemplateTypographySpec> = {
  compact: {
    fontSize: 13.5,
    lineHeight: 22,
    fontWeight: "400",
    tokenShadowWidth: 0.6,
    compactUnitsPerLine: 40,
    wideUnitsPerLine: 78,
  },
  standard: {
    fontSize: 15,
    lineHeight: 26,
    fontWeight: "500",
    tokenShadowWidth: 0.7,
    compactUnitsPerLine: 36,
    wideUnitsPerLine: 70,
  },
  large: {
    fontSize: 16.5,
    lineHeight: 29,
    fontWeight: "500",
    tokenShadowWidth: 0.75,
    compactUnitsPerLine: 32,
    wideUnitsPerLine: 62,
  },
};

export const TEMPLATE_FONT_SIZE = TEMPLATE_TYPOGRAPHY_PRESETS.standard.fontSize;
export const TEMPLATE_LINE_HEIGHT = TEMPLATE_TYPOGRAPHY_PRESETS.standard.lineHeight;
const TEMPLATE_PADDING_H = 14;
const TEMPLATE_PADDING_V = 12;

interface WebStyleCapableNode {
  focus?: () => void;
  setSelectionRange?: (start: number, end: number) => void;
  setSelection?: (start: number, end: number) => void;
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
  clientWidth?: number;
  offsetWidth?: number;
  style?: {
    caretColor?: string;
    webkitTextFillColor?: string;
    paddingRight?: string;
  };
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

const styles = StyleSheet.create({
  wrapperWide: {
    position: "relative",
    flex: 1,
    minHeight: 240,
  },
  wrapperAutoGrow: {
    position: "relative",
  },
  backdropLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    overflow: "hidden",
  },
  backdropContent: {
    paddingHorizontal: TEMPLATE_PADDING_H,
    paddingVertical: TEMPLATE_PADDING_V,
  },
  sharedText: {
    letterSpacing: 0.1,
  },
  inputWide: {
    flex: 1,
    minHeight: 240,
    paddingHorizontal: TEMPLATE_PADDING_H,
    paddingVertical: TEMPLATE_PADDING_V,
    letterSpacing: 0.1,
    textAlignVertical: "top",
  },
  inputAutoGrow: {
    paddingHorizontal: TEMPLATE_PADDING_H,
    paddingVertical: TEMPLATE_PADDING_V,
    letterSpacing: 0.1,
    textAlignVertical: "top",
  },
  tokenHighlight: {
    borderRadius: 4,
  },
});

export function estimateAutoGrowTemplateHeight(
  template: string,
  fontSizePreset: EditorFontSizePreset = "standard",
  compact = true,
): number {
  const spec = TEMPLATE_TYPOGRAPHY_PRESETS[fontSizePreset];
  const minHeight = compact ? 220 : 240;
  if (!template) return minHeight;
  const unitsPerLine = compact ? spec.compactUnitsPerLine : spec.wideUnitsPerLine;
  let visualLines = 0;
  for (const rawLine of template.split("\n")) {
    let units = 0;
    for (let i = 0; i < rawLine.length; i++) {
      units += rawLine.charCodeAt(i) > 0x7f ? 2 : 1;
    }
    visualLines += Math.max(1, Math.ceil(units / unitsPerLine));
  }
  return Math.max(minHeight, (visualLines + 2) * spec.lineHeight + TEMPLATE_PADDING_V * 2);
}

export function focusAndSelectTemplateInput(
  inputNode: unknown,
  selection: TemplateSelection,
  templateText: string,
  onScrollSynced?: (scrollTop: number) => void,
  lineHeight = TEMPLATE_LINE_HEIGHT,
): void {
  const target = inputNode as WebStyleCapableNode | null;
  if (!target) return;
  target.focus?.();
  if (typeof target.setSelectionRange === "function") {
    target.setSelectionRange(selection.start, selection.end);
  } else if (typeof target.setSelection === "function") {
    target.setSelection(selection.start, selection.end);
  }
  if (
    typeof target.scrollTop === "number" &&
    typeof target.scrollHeight === "number" &&
    typeof target.clientHeight === "number" &&
    target.scrollHeight > target.clientHeight
  ) {
    const lineIdx = templateText.slice(0, selection.start).split("\n").length - 1;
    const totalLines = Math.max(1, templateText.split("\n").length);
    const byLineHeight = lineIdx * lineHeight;
    const byRatio = (lineIdx / totalLines) * target.scrollHeight;
    const estimatedY = Math.max(byLineHeight, byRatio);
    const nextScrollTop = Math.max(0, estimatedY - target.clientHeight * 0.35);
    target.scrollTop = nextScrollTop;
    onScrollSynced?.(target.scrollTop);
  }
}

interface HighlightSegment {
  text: string;
  key: string | null;
}

export function buildTemplateHighlightSegments(template: string): HighlightSegment[] {
  if (!template) return [];
  const ranges = findTemplateTokenRanges(template);
  if (ranges.length === 0) return [{ text: template, key: null }];

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) {
      segments.push({ text: template.slice(cursor, range.start), key: null });
    }
    segments.push({ text: template.slice(range.start, range.end), key: range.key });
    cursor = range.end;
  }
  if (cursor < template.length) {
    segments.push({ text: template.slice(cursor), key: null });
  }
  return segments;
}

export function TemplateEditor({
  inputRef,
  backdropScrollRef,
  colors,
  compact,
  autoGrow = compact,
  platform,
  fontSizePreset = "standard",
  highlightPlaceholders = true,
  value,
  swatchMap,
  activePlaceholderKey,
  onChangeText,
  onSelectionChange,
}: {
  inputRef: RefObject<NativeTextInput | null>;
  backdropScrollRef: RefObject<NativeScrollView | null>;
  colors: ThemeColors;
  compact: boolean;
  autoGrow?: boolean;
  platform: "ios" | "android" | "web";
  fontSizePreset?: EditorFontSizePreset;
  highlightPlaceholders?: boolean;
  value: string;
  swatchMap: ReadonlyMap<string, PlaceholderSwatch>;
  activePlaceholderKey: string | null;
  onChangeText(next: string): void;
  onSelectionChange(selection: TemplateSelection): void;
}) {
  const spec = TEMPLATE_TYPOGRAPHY_PRESETS[fontSizePreset];
  const useBackdropHighlight = platform === "web" && highlightPlaceholders;
  const segments = useMemo(
    () => (useBackdropHighlight ? buildTemplateHighlightSegments(value) : []),
    [useBackdropHighlight, value],
  );
  const autoHeight = useMemo(
    () => (autoGrow ? estimateAutoGrowTemplateHeight(value, fontSizePreset, compact) : undefined),
    [autoGrow, value, fontSizePreset, compact],
  );
  const [scrollbarExtraPad, setScrollbarExtraPad] = useState(0);

  // On web, keep the native caret crisp when textarea text is transparent, and sync scroll/scrollbar width
  useEffect(() => {
    const node = inputRef.current as unknown as WebStyleCapableNode | null;
    if (!node) return;

    if (node.style) {
      node.style.caretColor = colors.foreground;
    }

    if (!useBackdropHighlight) return;

    const syncScroll = () => {
      if (typeof node.scrollTop === "number") {
        backdropScrollRef.current?.scrollTo({ y: node.scrollTop, animated: false });
      }
      if (typeof node.offsetWidth === "number" && typeof node.clientWidth === "number") {
        const nextExtra = Math.max(0, node.offsetWidth - node.clientWidth);
        setScrollbarExtraPad((prev) => (prev === nextExtra ? prev : nextExtra));
      }
    };

    syncScroll();
    node.addEventListener?.("scroll", syncScroll);
    return () => {
      node.removeEventListener?.("scroll", syncScroll);
    };
  }, [useBackdropHighlight, colors.foreground, inputRef, backdropScrollRef, value, autoGrow, fontSizePreset]);

  const typographyStyle = {
    fontSize: spec.fontSize,
    lineHeight: spec.lineHeight,
    fontWeight: spec.fontWeight,
  };

  return (
    <View
      testID="prompt-editor-template-stage"
      style={[
        autoGrow ? styles.wrapperAutoGrow : styles.wrapperWide,
        { backgroundColor: colors.surface0 },
      ]}
    >
      {useBackdropHighlight ? (
        <View
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          testID="prompt-editor-highlight-backdrop"
          style={styles.backdropLayer}
        >
          <ScrollView
            ref={backdropScrollRef}
            scrollEnabled={false}
            showsVerticalScrollIndicator={false}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={[
              styles.backdropContent,
              scrollbarExtraPad > 0 ? { paddingRight: TEMPLATE_PADDING_H + scrollbarExtraPad } : null,
              autoGrow && autoHeight ? { minHeight: autoHeight } : null,
            ]}
          >
            {value.length > 0 ? (
              <Text style={[styles.sharedText, typographyStyle, { color: colors.foreground }]}>
                {segments.map((seg, index) => {
                  if (!seg.key) {
                    return <Text key={index}>{seg.text}</Text>;
                  }
                  const swatch = swatchMap.get(seg.key);
                  const isActive = activePlaceholderKey === seg.key;
                  const fg = swatch ? swatch.fg : colors.accent;
                  const bg = swatch ? swatch.bg : colors.surface2;
                  return (
                    <Text
                      key={index}
                      testID={`editor-highlight-token-${seg.key}`}
                      style={[
                        styles.tokenHighlight,
                        {
                          color: fg,
                          backgroundColor: bg,
                          // Faux-bold via horizontal textShadow keeps exact 0px advance width parity with the textarea
                          textShadowColor: fg,
                          textShadowOffset: { width: spec.tokenShadowWidth, height: 0 },
                          textShadowRadius: 0,
                          textDecorationLine: isActive ? "underline" : "none",
                        },
                      ]}
                    >
                      {seg.text}
                    </Text>
                  );
                })}
                {"\n "}
              </Text>
            ) : null}
          </ScrollView>
        </View>
      ) : null}

      <TextInput
        ref={inputRef}
        testID="prompt-editor-template"
        accessibilityLabel="Prompt 模板正文"
        placeholder={"输入模板正文，使用 {{变量名}} 插入占位符，行首使用 {{?行标识}} 定义可选行（行内可嵌套其他 {{占位符}}）。"}
        placeholderTextColor={colors.foregroundMuted}
        selectionColor={colors.accent}
        multiline
        scrollEnabled={!autoGrow}
        value={value}
        onChangeText={onChangeText}
        onSelectionChange={(event) => {
          onSelectionChange(event.nativeEvent.selection);
        }}
        onScroll={(event) => {
          if (useBackdropHighlight) {
            const y = event.nativeEvent.contentOffset?.y;
            if (typeof y === "number") {
              backdropScrollRef.current?.scrollTo({ y, animated: false });
            }
          }
        }}
        style={[
          autoGrow ? styles.inputAutoGrow : styles.inputWide,
          typographyStyle,
          autoGrow && autoHeight ? { height: autoHeight } : null,
          {
            backgroundColor: "transparent",
            color: useBackdropHighlight ? "transparent" : colors.foreground,
          },
        ]}
      />
    </View>
  );
}
