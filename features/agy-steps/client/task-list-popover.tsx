import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginButtonContentProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, copyText } from "@getpaseo/plugin/client/ui";
import { formatStepsMarkdown, summarizeSteps } from "../shared/steps";
import type { PreferencesStore } from "./preferences";
import { StepList } from "./step-list";
import type { StepsStore } from "./store";

type Props = PluginButtonContentProps & {
  source: StepsStore;
  configuration: PreferencesStore;
  retry(): void;
  reloadPreferences(): void;
};

export function TaskListPopover({
  source,
  configuration,
  retry,
  reloadPreferences,
  theme,
  layout,
}: Props) {
  const snapshot = useSyncExternalStore(source.subscribe, source.get, source.get);
  const { error: prefsError } = useSyncExternalStore(
    configuration.subscribe,
    configuration.get,
    configuration.get,
  );
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { colors } = theme;
  const summary = summarizeSteps(snapshot.steps);

  useEffect(() => {
    return () => {
      clearTimeout(copyTimer.current);
    };
  }, []);

  async function handleCopy() {
    if (!snapshot.steps.length) return;
    clearTimeout(copyTimer.current);
    try {
      await copyText(formatStepsMarkdown(snapshot.steps));
      setCopyState("copied");
      copyTimer.current = setTimeout(() => setCopyState("idle"), 1800);
    } catch {
      setCopyState("error");
      copyTimer.current = setTimeout(() => setCopyState("idle"), 2400);
    }
  }

  const breakdownParts: string[] = [];
  if (summary.done > 0) breakdownParts.push(`${summary.done} 已完成`);
  if (summary.inProgress > 0) breakdownParts.push(`${summary.inProgress} 进行中`);
  if (summary.pending > 0) breakdownParts.push(`${summary.pending} 待处理`);
  if (summary.skipped > 0) breakdownParts.push(`${summary.skipped} 已跳过`);
  if (summary.failed > 0) breakdownParts.push(`${summary.failed} 失败`);

  const statusTone = summary.hasFailure
    ? colors.statusDanger
    : summary.isAllFinished
      ? colors.statusSuccess
      : summary.inProgress > 0
        ? colors.accent
        : colors.foregroundMuted;

  const statusHeading = summary.hasFailure
    ? "存在失败"
    : summary.isAllFinished
      ? "全部完成"
      : summary.inProgress > 0
        ? "进行中"
        : "待开始";

  // Paseo 0.20+ popovers provide a raw bounded canvas (maxWidth 420, maxHeight 440 on desktop; 80% sheet on compact).
  // Keep header & copy footer pinned while long step lists scroll cleanly inside the bounds.
  const padX = layout.compact ? 16 : 14;
  return (
    <View
      testID="agy-steps-popover"
      style={{
        flex: 1,
        minHeight: 0,
        width: layout.compact ? undefined : 380,
        maxWidth: "100%",
        minWidth: 0,
      }}
    >
      <View
        style={{
          gap: 8,
          minWidth: 0,
          paddingHorizontal: padX,
          paddingTop: layout.compact ? 12 : 14,
          paddingBottom: 10,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            minWidth: 0,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0, flexShrink: 1 }}>
            <Icon
              name={summary.hasFailure ? "TriangleAlert" : summary.isAllFinished ? "SquareCheck" : "ListTodo"}
              size={16}
              color={statusTone}
            />
            <Text
              accessibilityRole="header"
              style={{ color: colors.foreground, fontSize: 15, fontWeight: "600", lineHeight: 20 }}
            >
              任务列表
            </Text>
          </View>
          {summary.total > 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
              <Text style={{ color: statusTone, fontSize: 12, fontWeight: "600", lineHeight: 16 }}>
                {statusHeading}
              </Text>
              <Text
                selectable
                style={{
                  color: colors.foreground,
                  fontSize: 13,
                  fontWeight: "600",
                  lineHeight: 16,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {`${summary.done}/${summary.total}`}
              </Text>
            </View>
          ) : null}
        </View>

        {summary.total > 0 ? (
          <View style={{ gap: 6 }}>
            <View
              testID="agy-steps-progress"
              style={{
                height: 4,
                borderRadius: 2,
                backgroundColor: colors.surface2,
                flexDirection: "row",
                overflow: "hidden",
              }}
            >
              {summary.done > 0 ? (
                <View style={{ flex: summary.done, backgroundColor: colors.statusSuccess }} />
              ) : null}
              {summary.inProgress > 0 ? (
                <View style={{ flex: summary.inProgress, backgroundColor: colors.accent }} />
              ) : null}
              {summary.failed > 0 ? (
                <View style={{ flex: summary.failed, backgroundColor: colors.statusDanger }} />
              ) : null}
              {summary.skipped > 0 ? (
                <View style={{ flex: summary.skipped, backgroundColor: colors.border }} />
              ) : null}
              {summary.pending > 0 ? <View style={{ flex: summary.pending }} /> : null}
            </View>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
              {breakdownParts.join(" · ")}
            </Text>
          </View>
        ) : null}
      </View>

      <ScrollView
        style={{ flex: 1, minHeight: 0 }}
        contentContainerStyle={{ paddingHorizontal: padX, paddingVertical: 12, gap: 10 }}
      >
        {snapshot.removed ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
            此会话已移除或不再属于当前监听范围，请关闭此弹窗。
          </Text>
        ) : snapshot.steps.length > 0 ? (
          <StepList steps={snapshot.steps} theme={theme} />
        ) : (
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
            {snapshot.status === "loading" ? "正在读取步骤清单…" : "当前会话暂无步骤清单。"}
          </Text>
        )}

        {snapshot.status === "error" ? (
          <View
            style={{
              paddingTop: 10,
              borderTopWidth: 1,
              borderTopColor: colors.border,
              gap: 6,
            }}
          >
            <Text style={{ color: colors.statusWarning, fontSize: 12, lineHeight: 18 }}>
              {snapshot.warning || "时间线同步失败，当前显示的可能不是最新步骤。"}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="重新同步步骤清单"
              onPress={retry}
              style={{
                alignSelf: "flex-start",
                minHeight: 44,
                paddingHorizontal: 12,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: colors.border,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
              }}
            >
              <Icon name="RefreshCw" size={14} color={colors.accent} />
              <Text style={{ color: colors.accent, fontSize: 13, fontWeight: "500" }}>重新同步</Text>
            </Pressable>
          </View>
        ) : null}

        {prefsError ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重新读取步骤清单配置"
            onPress={reloadPreferences}
            style={{ minHeight: 44, justifyContent: "center" }}
          >
            <Text style={{ color: colors.accent, fontSize: 13 }}>配置读取失败，点此重试</Text>
          </Pressable>
        ) : null}
      </ScrollView>

      {snapshot.steps.length > 0 && !snapshot.removed ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: padX,
            paddingVertical: 10,
            borderTopWidth: 1,
            borderTopColor: colors.border,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="复制任务清单为 Markdown"
            onPress={() => {
              void handleCopy();
            }}
            style={{
              minHeight: layout.compact ? 44 : 34,
              paddingHorizontal: 10,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors.border,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Icon
              name={copyState === "copied" ? "Check" : "Copy"}
              size={14}
              color={copyState === "copied" ? colors.statusSuccess : colors.foregroundMuted}
            />
            <Text
              style={{
                color:
                  copyState === "error"
                    ? colors.statusDanger
                    : copyState === "copied"
                      ? colors.statusSuccess
                      : colors.foregroundMuted,
                fontSize: 12,
                fontWeight: "500",
              }}
            >
              {copyState === "copied"
                ? "已复制 Markdown"
                : copyState === "error"
                  ? "复制失败"
                  : "复制清单"}
            </Text>
          </Pressable>
          <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>
            {summary.percent}%
          </Text>
        </View>
      ) : null}
    </View>
  );
}
