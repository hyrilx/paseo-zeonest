import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, Icon, Markdown } from "@getpaseo/plugin/client/ui";
import type { ActionDetailPayload, TimelineActionNode, TruncatedTextBlock } from "../shared/contracts";
import {
  formatClockTime,
  formatDuration,
  formatSpeed,
  formatTokens,
  precisionLabel,
  TIMELINE_AXIS_META,
} from "../shared/format";
import { axisColor } from "./insights-view";
import type { ActionDetailState } from "./use-session-inspection";

export type ActionInspectorTabId = "overview" | "preview" | "params" | "result" | "raw" | "timing";

const INSPECTOR_TABS: ReadonlyArray<{ id: ActionInspectorTabId; label: string }> = [
  { id: "overview", label: "概述" },
  { id: "preview", label: "预览" },
  { id: "params", label: "参数" },
  { id: "result", label: "结果" },
  { id: "raw", label: "原始内容" },
  { id: "timing", label: "计时" },
];

function statusBadgeMeta(
  status: TimelineActionNode["status"],
  theme: PluginTheme,
): { label: string; color: string } {
  if (status === "failed") return { label: "失败", color: theme.colors.statusDanger };
  if (status === "canceled") return { label: "已取消", color: theme.colors.statusWarning };
  if (status === "running") return { label: "运行中", color: theme.colors.accent };
  return { label: "完成", color: theme.colors.statusSuccess };
}

function timingSourceLabel(source: ActionDetailPayload["timing"]["timingSource"]): string {
  if (source === "observed") return "实时流式观测";
  if (source === "local") return "本地日志精确计时";
  if (source === "running") return "进行中（尚未闭合）";
  return "时间线事件时间戳";
}

function pickCopyableText(detail: ActionDetailPayload | null, tab: ActionInspectorTabId, fallbackSummary: string): string {
  if (!detail) return fallbackSummary;
  if (tab === "preview") return detail.preview.body.text || detail.overview.summary;
  if (tab === "params") return detail.params.raw.text;
  if (tab === "result") return detail.result.body.text;
  if (tab === "raw") return detail.raw.text;
  if (tab === "timing") {
    return [
      `动作: #${detail.overview.turnIndex}.${detail.overview.turnActionIndex} ${detail.overview.name}`,
      `开始: ${formatClockTime(detail.timing.startedAt, true)}`,
      `结束: ${detail.timing.endedAt ? formatClockTime(detail.timing.endedAt, true) : "进行中"}`,
      `耗时: ${detail.timing.durationMs !== null ? formatDuration(detail.timing.durationMs) : "进行中"}`,
      `序号: seq ${detail.timing.seqStart}..${detail.timing.seqEnd}`,
    ].join("\n");
  }
  return [
    `#${detail.overview.turnIndex}.${detail.overview.turnActionIndex} ${detail.overview.name}`,
    detail.overview.target ? `目标: ${detail.overview.target}` : "",
    detail.overview.summary,
    detail.overview.errorMessage ? `错误: ${detail.overview.errorMessage}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function activeTruncatedBlock(detail: ActionDetailPayload | null, tab: ActionInspectorTabId): TruncatedTextBlock | null {
  if (!detail) return null;
  if (tab === "preview") return detail.preview.body;
  if (tab === "params") return detail.params.raw;
  if (tab === "result") return detail.result.body;
  if (tab === "raw") return detail.raw;
  return null;
}

export function ActionDetailInspector({
  action,
  detailState,
  theme,
  defaultTab = "overview",
  crossJumpLabel,
  crossJumpAccessibilityLabel,
  onCrossJump,
  onExpandFull,
  onLoadNextChunk,
  onClose,
}: {
  action: TimelineActionNode;
  detailState: ActionDetailState;
  theme: PluginTheme;
  defaultTab?: ActionInspectorTabId;
  crossJumpLabel?: string;
  crossJumpAccessibilityLabel?: string;
  onCrossJump?: () => void;
  onExpandFull: () => void;
  onLoadNextChunk?: (nextCharOffset: number) => void;
  onClose?: () => void;
}) {
  const [activeTab, setActiveTab] = useState<ActionInspectorTabId>(defaultTab);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [action.actionId, activeTab]);

  const colors = theme.colors;
  const detail = detailState.actionId === action.actionId ? detailState.detail : null;
  const statusMeta = statusBadgeMeta(action.status, theme);
  const laneMeta = TIMELINE_AXIS_META[action.axis];
  const laneTint = axisColor(action.axis, theme);
  const truncatedBlock = activeTruncatedBlock(detail, activeTab);

  const handleCopy = async () => {
    try {
      await copyText(pickCopyableText(detail, activeTab, action.summary || action.previewExcerpt));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <View
      style={{
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
        padding: 12,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <View
              style={{
                paddingHorizontal: 6,
                paddingVertical: 2,
                borderRadius: 4,
                backgroundColor: colors.surface2,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
              }}
            >
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: laneTint }} />
              <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>
                {laneMeta.shortLabel}
              </Text>
            </View>
            <Text
              style={{
                color: colors.foreground,
                fontSize: 13,
                lineHeight: 18,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
              }}
            >
              {`#${action.turnIndex}.${action.turnActionIndex} · ${action.name}`}
            </Text>
            <Text style={{ color: statusMeta.color, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>
              {statusMeta.label}
            </Text>
          </View>
          {action.target ? (
            <Text selectable numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
              {action.target}
            </Text>
          ) : null}
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="复制动作详情内容"
            onPress={() => {
              void handleCopy();
            }}
            style={{
              minHeight: 28,
              paddingHorizontal: 8,
              borderRadius: 5,
              backgroundColor: colors.surface2,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
            }}
          >
            <Icon name={copied ? "Check" : "Copy"} size={12} color={copied ? colors.statusSuccess : colors.foregroundMuted} />
            <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 15 }}>{copied ? "已复制" : "复制"}</Text>
          </Pressable>

          {crossJumpLabel && onCrossJump ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={crossJumpAccessibilityLabel ?? crossJumpLabel}
              onPress={onCrossJump}
              style={{
                minHeight: 28,
                paddingHorizontal: 8,
                borderRadius: 5,
                backgroundColor: colors.surface2,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
              }}
            >
              <Text style={{ color: colors.accent, fontSize: 11, lineHeight: 15, fontWeight: "500" }}>
                {crossJumpLabel}
              </Text>
              <Icon name="ArrowUpRight" size={11} color={colors.accent} />
            </Pressable>
          ) : null}

          {onClose ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="收起动作详情"
              onPress={onClose}
              style={{ width: 28, height: 28, borderRadius: 5, alignItems: "center", justifyContent: "center" }}
            >
              <Icon name="X" size={13} color={colors.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {INSPECTOR_TABS.map((tabItem) => {
          const selected = activeTab === tabItem.id;
          return (
            <Pressable
              key={tabItem.id}
              accessibilityRole="button"
              accessibilityLabel={`动作详情页签：${tabItem.label}`}
              onPress={() => setActiveTab(tabItem.id)}
              style={{
                minHeight: 28,
                paddingHorizontal: 9,
                borderRadius: 5,
                backgroundColor: selected ? colors.foreground : colors.surface2,
                justifyContent: "center",
              }}
            >
              <Text
                style={{
                  color: selected ? colors.surface0 : colors.foregroundMuted,
                  fontSize: 11,
                  lineHeight: 15,
                  fontWeight: selected ? "600" : "500",
                }}
              >
                {tabItem.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {detailState.loading && !detail ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>正在按需读取动作原文详情…</Text>
      ) : null}

      {detailState.error ? (
        <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>{detailState.error}</Text>
      ) : null}

      {activeTab === "overview" ? (
        <View style={{ gap: 6 }}>
          <Text selectable style={{ color: colors.foreground, fontSize: 12, lineHeight: 18 }}>
            {detail?.overview.summary || action.summary || "无摘要"}
          </Text>
          {detail?.overview.errorMessage ? (
            <View
              style={{
                paddingHorizontal: 9,
                paddingVertical: 6,
                borderRadius: 6,
                backgroundColor: colors.surface2,
                borderLeftWidth: 2,
                borderLeftColor: colors.statusDanger,
              }}
            >
              <Text selectable style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>
                {detail.overview.errorMessage}
              </Text>
            </View>
          ) : null}

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
              {`耗时 ${action.durationMs !== null ? formatDuration(action.durationMs) : "运行中"}`}
            </Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
              {`估算体积 ${formatTokens(detail?.overview.estimatedTokens ?? action.estimatedTokens)} tok`}
            </Text>
            {action.exitCode !== null ? (
              <Text
                style={{
                  color: action.exitCode === 0 ? colors.statusSuccess : colors.statusDanger,
                  fontSize: 11,
                  lineHeight: 16,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {`退出码 ${action.exitCode}`}
              </Text>
            ) : null}
            {action.linesAdded > 0 || action.linesRemoved > 0 ? (
              <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
                {`+${action.linesAdded} / -${action.linesRemoved} 行`}
              </Text>
            ) : null}
          </View>

          {detail && detail.overview.attachments.length > 0 ? (
            <View style={{ gap: 3 }}>
              {detail.overview.attachments.map((att, idx) => (
                <Text
                  key={`${att.name}:${idx}`}
                  style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}
                >
                  {`附件：${att.name} (${att.mimeType}, ~${formatTokens(att.estimatedTokens)} tok)`}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {activeTab === "preview" && detail ? (
        <View style={{ gap: 8 }}>
          {detail.preview.metaLines.length > 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {detail.preview.metaLines.map((line, index) => (
                <View
                  key={`${line}:${index}`}
                  style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 4, backgroundColor: colors.surface2 }}
                >
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>{line}</Text>
                </View>
              ))}
            </View>
          ) : null}

          {detail.preview.todoItems.length > 0 ? (
            <View style={{ gap: 4 }}>
              {detail.preview.todoItems.map((todo, idx) => (
                <Text key={`${todo.text}:${idx}`} style={{ color: colors.foreground, fontSize: 12, lineHeight: 17 }}>
                  {`${todo.status === "completed" ? "[✓]" : todo.status === "in_progress" ? "[→]" : "[ ]"} ${todo.text}`}
                </Text>
              ))}
            </View>
          ) : null}

          {detail.preview.kind === "markdown" && detail.preview.body.text ? (
            <View style={{ padding: 8, borderRadius: 6, backgroundColor: colors.surface0 }}>
              <Markdown>{detail.preview.body.text}</Markdown>
            </View>
          ) : (
            <View style={{ padding: 9, borderRadius: 6, backgroundColor: colors.surface0 }}>
              <Text selectable style={{ color: colors.foreground, fontSize: 12, lineHeight: 18 }}>
                {detail.preview.body.text || action.previewExcerpt || "无预览内容"}
              </Text>
            </View>
          )}
        </View>
      ) : null}

      {activeTab === "params" && detail ? (
        <View style={{ gap: 8 }}>
          {detail.params.entries.length > 0 ? (
            <View style={{ gap: 4 }}>
              {detail.params.entries.map((entry) => (
                <View
                  key={entry.key}
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: 10,
                    paddingVertical: 3,
                    borderBottomWidth: 1,
                    borderBottomColor: colors.border,
                  }}
                >
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontWeight: "600" }}>
                    {entry.key}
                  </Text>
                  <Text
                    selectable
                    numberOfLines={3}
                    style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, flex: 1, textAlign: "right" }}
                  >
                    {entry.value}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          <View style={{ padding: 9, borderRadius: 6, backgroundColor: colors.surface0 }}>
            <Text selectable style={{ color: colors.foreground, fontSize: 11, lineHeight: 17 }}>
              {detail.params.raw.text || "无工具参数"}
            </Text>
          </View>
        </View>
      ) : null}

      {activeTab === "result" && detail ? (
        <View style={{ gap: 6 }}>
          {detail.result.hasResult ? (
            <View
              style={{
                padding: 9,
                borderRadius: 6,
                backgroundColor: colors.surface0,
                borderLeftWidth: detail.result.isError ? 2 : 0,
                borderLeftColor: detail.result.isError ? colors.statusDanger : undefined,
              }}
            >
              <Text
                selectable
                style={{
                  color: detail.result.isError ? colors.statusDanger : colors.foreground,
                  fontSize: 12,
                  lineHeight: 18,
                }}
              >
                {detail.result.body.text || "（空返回结果）"}
              </Text>
            </View>
          ) : (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>该动作无独立返回体</Text>
          )}
        </View>
      ) : null}

      {activeTab === "raw" && detail ? (
        <View style={{ padding: 9, borderRadius: 6, backgroundColor: colors.surface0 }}>
          <Text selectable style={{ color: colors.foreground, fontSize: 11, lineHeight: 17 }}>
            {detail.raw.text || "无原始时间线事件"}
          </Text>
        </View>
      ) : null}

      {activeTab === "timing" ? (
        <View style={{ gap: 5 }}>
          <TimingRow label="开始时间" value={formatClockTime(detail?.timing.startedAt ?? action.startedAt, true)} theme={theme} />
          <TimingRow
            label="结束时间"
            value={
              (detail?.timing.endedAt ?? action.endedAt) !== null
                ? formatClockTime(detail?.timing.endedAt ?? action.endedAt, true)
                : "进行中"
            }
            theme={theme}
          />
          <TimingRow
            label="墙钟耗时"
            value={
              (detail?.timing.durationMs ?? action.durationMs) !== null
                ? formatDuration(detail?.timing.durationMs ?? action.durationMs)
                : "进行中（未完成）"
            }
            theme={theme}
          />
          {(detail?.timing.ttftMs ?? action.ttftMs) !== null ? (
            <TimingRow label="首字延迟 TTFT" value={formatDuration(detail?.timing.ttftMs ?? action.ttftMs)} theme={theme} />
          ) : null}
          {detail?.timing.decodeMs !== null && detail?.timing.decodeMs !== undefined ? (
            <TimingRow label="流式解码耗时" value={formatDuration(detail.timing.decodeMs)} theme={theme} />
          ) : null}
          {(detail?.timing.tps ?? action.tps) !== null ? (
            <TimingRow
              label="输出速度"
              value={`${formatSpeed(detail?.timing.tps ?? action.tps, detail?.timing.tpsSource ?? action.tpsSource)} (${precisionLabel(detail?.timing.tpsSource ?? action.tpsSource)})`}
              theme={theme}
            />
          ) : null}
          <TimingRow label="计时来源" value={timingSourceLabel(detail?.timing.timingSource ?? action.timingSource)} theme={theme} />
          <TimingRow
            label="事件序号区间"
            value={`seq ${detail?.timing.seqStart ?? action.seqStart}..${detail?.timing.seqEnd ?? action.seqEnd}`}
            theme={theme}
          />
        </View>
      ) : null}

      {truncatedBlock && truncatedBlock.truncated ? (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingTop: 4,
          }}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
            {detail?.expanded
              ? truncatedBlock.nextCharOffset !== null && truncatedBlock.nextCharOffset !== undefined && onLoadNextChunk
                ? `已加载 ${truncatedBlock.text.length.toLocaleString("en-US")} / ${truncatedBlock.totalChars.toLocaleString("en-US")} 字符`
                : `已达单步展开安全上限（原文共 ${truncatedBlock.totalChars.toLocaleString("en-US")} 字符）`
              : `已安全截断显示（原文共 ${truncatedBlock.totalChars.toLocaleString("en-US")} 字符）`}
          </Text>
          {!detail?.expanded ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="加载完整动作内容"
              disabled={detailState.expanding}
              onPress={onExpandFull}
              style={{
                minHeight: 28,
                paddingHorizontal: 10,
                borderRadius: 5,
                backgroundColor: colors.surface2,
                justifyContent: "center",
                opacity: detailState.expanding ? 0.55 : 1,
              }}
            >
              <Text style={{ color: colors.accent, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>
                {detailState.expanding ? "加载中…" : "加载完整内容"}
              </Text>
            </Pressable>
          ) : truncatedBlock.nextCharOffset !== null && truncatedBlock.nextCharOffset !== undefined && onLoadNextChunk ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="加载下一段正文"
              disabled={detailState.expanding}
              onPress={() => onLoadNextChunk(truncatedBlock.nextCharOffset!)}
              style={{
                minHeight: 28,
                paddingHorizontal: 10,
                borderRadius: 5,
                backgroundColor: colors.surface2,
                justifyContent: "center",
                opacity: detailState.expanding ? 0.55 : 1,
              }}
            >
              <Text style={{ color: colors.accent, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>
                {detailState.expanding ? "加载中…" : "加载下一段正文"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function TimingRow({ label, value, theme }: { label: string; value: string; theme: PluginTheme }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{label}</Text>
      <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17, fontVariant: ["tabular-nums"] }}>
        {value}
      </Text>
    </View>
  );
}
