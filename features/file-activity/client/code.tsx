import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { copyText, ScrollView } from "@getpaseo/plugin/client/ui";
import { Action, type Colors } from "./controls";
import { visibleCodeLines } from "./code-lines";

const MAX_EXPAND_ALL_LINES = 5000;
const webWrap = Platform.OS === "web" ? ({ overflowWrap: "anywhere" } as const) : {};

export function Code({
  text,
  diff,
  isSnippetDiff = false,
  defaultWordWrap = false,
  colors,
  previewLines,
  compact,
}: {
  text: string;
  diff: boolean;
  isSnippetDiff?: boolean;
  defaultWordWrap?: boolean;
  colors: Colors;
  previewLines: number;
  compact: boolean;
}) {
  const [count, setCount] = useState(previewLines);
  const [wordWrap, setWordWrap] = useState(defaultWordWrap);
  const [copy, setCopy] = useState<"idle" | "pending" | "done" | "error">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCount((prev) => Math.max(prev, previewLines));
  }, [previewLines]);

  useEffect(() => {
    setWordWrap(defaultWordWrap);
  }, [defaultWordWrap]);

  useEffect(() => {
    setCopy("idle");
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [text]);

  const lines = useMemo(() => visibleCodeLines(text, diff), [text, diff]);
  const added = useMemo(() => lines.filter((line) => line.kind === "add").length, [lines]);
  const removed = useMemo(() => lines.filter((line) => line.kind === "remove").length, [lines]);
  const hasOldGutter = useMemo(() => diff && lines.some((line) => line.old !== undefined), [diff, lines]);
  const hasNextGutter = useMemo(() => lines.some((line) => line.next !== undefined), [lines]);
  const visible = Math.min(count, lines.length);
  const font = {
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontSize: 12,
    lineHeight: 20,
  } as const;
  const digits = lines.reduce(
    (max, line) => Math.max(max, String(Math.max(line.old ?? 0, line.next ?? 0)).length),
    3,
  );
  const gutter = digits * 7.5 + 10;

  const headerTitle = diff
    ? isSnippetDiff
      ? "片段 DIFF · 相对行号"
      : "DIFF"
    : "正文 · 相对行号";

  const handleCopy = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setCopy("pending");
    void copyText(text).then(
      () => {
        setCopy("done");
        timerRef.current = setTimeout(() => {
          setCopy("idle");
          timerRef.current = null;
        }, 2200);
      },
      () => setCopy("error"),
    );
  };

  const renderedRows = (
    <View style={{ minWidth: "100%", paddingVertical: 5 }}>
      {lines.slice(0, count).map((line, index) => {
        const changed = line.kind === "add" || line.kind === "remove";
        const tone =
          line.kind === "add"
            ? colors.statusSuccess
            : line.kind === "remove"
              ? colors.statusDanger
              : colors.accent;
        const displayText =
          diff && ["add", "remove", "context"].includes(line.kind)
            ? line.text.slice(1)
            : line.text || " ";
        return (
          <View key={index} testID={"code-line-" + index} style={{ flexDirection: "row", minHeight: 20 }}>
            {changed || line.kind === "hunk" ? (
              <View
                pointerEvents="none"
                style={{
                  ...StyleSheet.absoluteFillObject,
                  backgroundColor: tone,
                  opacity: line.kind === "hunk" ? 0.07 : 0.11,
                }}
              />
            ) : null}
            {hasOldGutter ? (
              <Text
                accessible={false}
                style={{
                  ...font,
                  width: gutter,
                  paddingRight: 6,
                  textAlign: "right",
                  color: colors.foregroundMuted,
                  fontVariant: ["tabular-nums"],
                  flexShrink: 0,
                }}
              >
                {line.old ?? ""}
              </Text>
            ) : null}
            {hasNextGutter ? (
              <Text
                accessible={false}
                style={{
                  ...font,
                  width: gutter,
                  paddingRight: 6,
                  textAlign: "right",
                  color: colors.foregroundMuted,
                  borderRightWidth: 1,
                  borderRightColor: colors.border,
                  fontVariant: ["tabular-nums"],
                  flexShrink: 0,
                }}
              >
                {line.next ?? ""}
              </Text>
            ) : null}
            {diff ? (
              <Text
                accessible={false}
                style={{
                  ...font,
                  width: 18,
                  textAlign: "center",
                  color: changed ? tone : colors.foregroundMuted,
                  fontWeight: changed ? "700" : "400",
                  flexShrink: 0,
                }}
              >
                {line.kind === "add" ? "+" : line.kind === "remove" ? "−" : ""}
              </Text>
            ) : null}
            <Text
              selectable
              style={{
                ...font,
                ...(wordWrap ? { flex: 1, minWidth: 0, ...webWrap } : { flexShrink: 0 }),
                paddingLeft: diff ? (hasNextGutter ? 2 : 4) : 10,
                paddingRight: 14,
                color:
                  line.kind === "hunk"
                    ? colors.accent
                    : line.kind === "meta"
                      ? colors.foregroundMuted
                      : colors.foreground,
              }}
            >
              {displayText}
            </Text>
          </View>
        );
      })}
      {!lines.length ? (
        <Text style={{ ...font, paddingHorizontal: 12, color: colors.foregroundMuted }}>
          （空正文）
        </Text>
      ) : null}
    </View>
  );

  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 6,
        overflow: "hidden",
        backgroundColor: colors.surface0,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          paddingHorizontal: 8,
          paddingVertical: 3,
          gap: 6,
          backgroundColor: colors.surface1,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
          {headerTitle}
        </Text>
        {diff ? (
          <View
            accessibilityLabel={"新增 " + added + " 行，删除 " + removed + " 行"}
            style={{ flexDirection: "row", gap: 6 }}
          >
            <Text style={{ ...font, fontSize: 11, color: colors.statusSuccess, fontWeight: "600" }}>
              +{added}
            </Text>
            <Text style={{ ...font, fontSize: 11, color: colors.statusDanger, fontWeight: "600" }}>
              −{removed}
            </Text>
          </View>
        ) : (
          <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>
            {lines.length} 行
          </Text>
        )}
        <View style={{ flex: 1 }} />
        <Action
          colors={colors}
          compact={compact}
          role="checkbox"
          selected={wordWrap}
          label="切换自动换行"
          text=""
          icon="WrapText"
          onPress={() => setWordWrap((value) => !value)}
        />
        <Action
          colors={colors}
          compact={compact}
          label={diff ? "复制完整差异" : "复制完整正文"}
          text={copy === "done" ? "已复制" : "复制"}
          icon={copy === "done" ? "Check" : "Copy"}
          tone={copy === "done" ? colors.statusSuccess : undefined}
          disabled={copy === "pending"}
          onPress={handleCopy}
        />
      </View>

      <ScrollView
        nestedScrollEnabled
        style={{ maxHeight: compact ? 280 : 380 }}
        accessibilityLabel={diff ? "差异内容" : "文件正文"}
      >
        {wordWrap ? (
          renderedRows
        ) : (
          <ScrollView horizontal contentContainerStyle={{ minWidth: "100%" }}>
            {renderedRows}
          </ScrollView>
        )}
      </ScrollView>

      {visible < lines.length ? (
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 6,
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingHorizontal: 8,
            paddingVertical: 3,
            backgroundColor: colors.surface1,
          }}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>
            已显示 {visible} / {lines.length} 行
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Action
              colors={colors}
              compact={compact}
              label="继续显示"
              text={"再显示 " + Math.min(previewLines, lines.length - visible) + " 行"}
              icon="ChevronDown"
              onPress={() => setCount((value) => value + previewLines)}
            />
            {lines.length <= MAX_EXPAND_ALL_LINES ? (
              <Action
                colors={colors}
                compact={compact}
                label="展开全部"
                text="全部"
                onPress={() => setCount(lines.length)}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {copy === "error" ? (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: colors.statusDanger, fontSize: 12, padding: 8 }}
        >
          复制失败，请重试或选择正文复制。
        </Text>
      ) : null}
    </View>
  );
}
