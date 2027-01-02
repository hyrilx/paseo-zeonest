import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import {
  FLOW_TAG_LABELS,
  type BackgroundWorkBrief,
  type CockpitTurnBehavior,
  type CompanionSessionStatsSummary,
  type FlowTag,
  type QueueItemBrief,
  type QueueRecoveryItem,
} from "../../shared/contracts";
import {
  COCKPIT_BUCKET_LABELS,
  formatSnoozeRemainingZh,
  type TriagedAgentNode,
} from "../../shared/triage";
import {
  CockpitChip,
  CockpitIconButton,
  SectionHeader,
  StatusSignalDot,
  type PressState,
} from "./cockpit-primitives";
import {
  TABULAR_NUMS,
  bucketToneColor,
  flowTagToneColors,
  type CockpitPalette,
} from "./cockpit-theme";

const HAIRLINE = StyleSheet.hairlineWidth || 1;

const FLOW_TAGS: readonly FlowTag[] = ["none", "followup", "reviewing", "blocked", "ready"];

const SNOOZE_PRESETS: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 15, label: "15m" },
  { minutes: 60, label: "1h" },
  { minutes: 240, label: "4h" },
];

const REPLY_BEHAVIORS: ReadonlyArray<{ value: CockpitTurnBehavior; label: string }> = [
  { value: "queue", label: "排队" },
  { value: "steer", label: "插话" },
  { value: "interrupt", label: "中断" },
];

export type CompanionProbeStatus = "probing" | "enabled" | "disabled" | "probe_failed";

function formatCompactMetric(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

const styles = StyleSheet.create({
  section: {
    paddingVertical: 11,
    borderBottomWidth: HAIRLINE,
    gap: 8,
  },
  callout: {
    borderRadius: 8,
    padding: 10,
    gap: 8,
    position: "relative",
    overflow: "hidden",
    marginVertical: 4,
  },
  calloutStripe: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: 2.5,
  },
  rowBetween: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
  },
  rowLead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  rowTrail: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  wrapRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
  },
  statsStrip: {
    flexDirection: "row",
    alignItems: "stretch",
    borderRadius: 7,
    overflow: "hidden",
    borderWidth: 1,
  },
  statsCell: {
    flex: 1,
    paddingHorizontal: 8,
    paddingVertical: 7,
    gap: 2,
    minWidth: 0,
  },
  statsDividerV: {
    width: HAIRLINE,
    marginVertical: 6,
  },
  statsGrid2: {
    gap: 6,
  },
  statsGridRow: {
    flexDirection: "row",
    gap: 6,
  },
  statsGridCell: {
    flex: 1,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 6,
    gap: 2,
    minWidth: 0,
  },
  linkRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderRadius: 7,
    minWidth: 0,
  },
  listItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingVertical: 5,
    borderTopWidth: HAIRLINE,
    minWidth: 0,
  },
  queueInput: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    minHeight: 52,
    textAlignVertical: "top",
  },
  recoveryCard: {
    borderWidth: 1,
    borderRadius: 7,
    padding: 8,
    gap: 6,
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  snoozeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  segmentedBar: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 6,
    borderWidth: 1,
    padding: 2,
    gap: 2,
  },
  segmentedBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  noticeStrip: {
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
    marginTop: 4,
  },
  dockWrap: {
    borderTopWidth: HAIRLINE,
    paddingHorizontal: 10,
    paddingTop: 7,
    paddingBottom: 9,
    gap: 6,
  },
  dockQueueBox: {
    borderWidth: 1,
    borderRadius: 8,
    overflow: "hidden",
  },
  dockQueueHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 9,
    paddingVertical: 6,
    minWidth: 0,
  },
  dockQueueBody: {
    borderTopWidth: HAIRLINE,
    paddingHorizontal: 9,
    paddingVertical: 6,
    gap: 6,
  },
  dockQueueItem: {
    gap: 5,
    paddingTop: 6,
    borderTopWidth: HAIRLINE,
  },
  dockQueueItemTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    minWidth: 0,
  },
  dockQueueActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    flexWrap: "wrap",
    gap: 4,
  },
  dockComposerCard: {
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingTop: 7,
    paddingBottom: 6,
    gap: 6,
  },
  dockComposerInput: {
    width: "100%",
    minWidth: 0,
    lineHeight: 19,
    paddingVertical: 2,
    textAlignVertical: "top",
  },
  dockComposerFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    minWidth: 0,
  },
  dockModeGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 1,
  },
  dockModeBtn: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
  },
  dockSendBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 6,
    flexShrink: 0,
  },
});

export function CompanionInsightsSection({
  sessionStatsStatus,
  fileActivityStatus,
  visibleCompanionStats,
  sessionStatsError,
  isInitializing = false,
  onOpenSessionStats,
  onOpenFileActivity,
  onRetrySessionStats,
  palette: p,
}: {
  sessionStatsStatus: CompanionProbeStatus;
  fileActivityStatus: CompanionProbeStatus;
  visibleCompanionStats: CompanionSessionStatsSummary | null;
  sessionStatsError: string | null;
  isInitializing?: boolean;
  onOpenSessionStats: () => void;
  onOpenFileActivity: () => void;
  onRetrySessionStats: () => void;
  palette: CockpitPalette;
}) {
  const [stripWidth, setStripWidth] = useState(360);
  const narrow = stripWidth < 305;

  if (sessionStatsStatus !== "enabled" && fileActivityStatus !== "enabled") {
    return null;
  }

  const toolsValue = visibleCompanionStats?.counts?.tools ?? 0;
  const toolsFailed = visibleCompanionStats?.counts?.toolsFailed ?? 0;
  const ctxPct = visibleCompanionStats?.context?.percent;
  const ctxTone = visibleCompanionStats?.context?.tone;
  let ctxColor = p.fg;
  if (ctxTone === "danger") ctxColor = p.danger;
  else if (ctxTone === "warning") ctxColor = p.warning;

  const cachePct = visibleCompanionStats?.cache?.hitPercent;
  const cacheColor =
    typeof cachePct === "number" && cachePct >= 50 ? p.success : p.fg;

  const costUsd = visibleCompanionStats?.usage?.totalCostUsd;
  const inTok = visibleCompanionStats?.usage?.inputTokens;
  const outTok = visibleCompanionStats?.usage?.outputTokens;
  const hasTokens = typeof inTok === "number" || typeof outTok === "number";
  const tokenPairLabel = `${formatCompactMetric(inTok)} / ${formatCompactMetric(outTok)}`;
  const costLabel =
    typeof costUsd === "number" ? `$${costUsd.toFixed(costUsd < 0.1 ? 3 : 2)}` : null;
  const usagePrimary = costLabel ?? (hasTokens ? tokenPairLabel : "—");
  const usageSecondary = costLabel && hasTokens ? tokenPairLabel : null;

  const filesTouched = visibleCompanionStats?.execution?.filesTouched;

  return (
    <View
      style={[styles.section, { borderBottomColor: p.hairline }]}
      onLayout={(ev) => {
        const w = ev.nativeEvent?.layout?.width;
        if (typeof w === "number" && w > 0) setStripWidth(w);
      }}
    >
      {sessionStatsStatus === "enabled" ? (
        <View style={{ gap: 7 }} testID="cockpit-companion-session-stats">
          <SectionHeader
            title="会话洞察"
            palette={p}
            trailing={
              <CockpitIconButton
                icon="ArrowUpRight"
                label="打开洞察"
                size="xs"
                tone="ghost"
                accessibilityLabel="打开会话洞察"
                palette={p}
                onPress={onOpenSessionStats}
              />
            }
          />

          {isInitializing ? (
            <Text
              testID="cockpit-companion-session-stats-initializing"
              style={{ color: p.fgSubtle, fontSize: p.fontSm }}
            >
              会话初始化中，首轮开始后自动同步洞察…
            </Text>
          ) : sessionStatsError ? (
            <View style={styles.rowBetween}>
              <Text style={{ color: p.danger, fontSize: p.fontSm, flex: 1, minWidth: 0 }}>
                {sessionStatsError}
              </Text>
              <CockpitChip label="重试" fgColor={p.accent} palette={p} onPress={onRetrySessionStats} />
            </View>
          ) : visibleCompanionStats ? (
            narrow ? (
              <View style={styles.statsGrid2}>
                <View style={styles.statsGridRow}>
                  <View style={[styles.statsGridCell, { backgroundColor: p.surface1 }]}>
                    <Text style={{ color: p.fgSubtle, fontSize: p.fontXs }}>工具</Text>
                    <View style={styles.rowLead}>
                      <Text style={{ color: p.fg, fontSize: p.fontBase, fontWeight: "600", fontVariant: [...TABULAR_NUMS] }}>
                        {toolsValue}
                      </Text>
                      {toolsFailed > 0 ? (
                        <Text style={{ color: p.danger, fontSize: p.fontXs, fontWeight: "600", fontVariant: [...TABULAR_NUMS] }}>
                          {toolsFailed} 错
                        </Text>
                      ) : null}
                    </View>
                  </View>
                  <View style={[styles.statsGridCell, { backgroundColor: p.surface1 }]}>
                    <Text style={{ color: p.fgSubtle, fontSize: p.fontXs }}>上下文</Text>
                    <Text style={{ color: ctxColor, fontSize: p.fontBase, fontWeight: "600", fontVariant: [...TABULAR_NUMS] }}>
                      {typeof ctxPct === "number" ? `${Math.round(ctxPct)}%` : "—"}
                    </Text>
                  </View>
                </View>
                <View style={styles.statsGridRow}>
                  <View style={[styles.statsGridCell, { backgroundColor: p.surface1 }]}>
                    <Text style={{ color: p.fgSubtle, fontSize: p.fontXs }}>缓存</Text>
                    <Text style={{ color: cacheColor, fontSize: p.fontBase, fontWeight: "600", fontVariant: [...TABULAR_NUMS] }}>
                      {typeof cachePct === "number" ? `${Math.round(cachePct)}%` : "—"}
                    </Text>
                  </View>
                  <View style={[styles.statsGridCell, { backgroundColor: p.surface1 }]}>
                    <Text style={{ color: p.fgSubtle, fontSize: p.fontXs }}>用量</Text>
                    <Text numberOfLines={1} style={{ color: p.fg, fontSize: p.fontBase, fontWeight: "600", fontVariant: [...TABULAR_NUMS] }}>
                      {usagePrimary}
                    </Text>
                    {usageSecondary ? (
                      <Text numberOfLines={1} style={{ color: p.fgSubtle, fontSize: p.fontXs, fontVariant: [...TABULAR_NUMS] }}>
                        {usageSecondary}
                      </Text>
                    ) : null}
                  </View>
                </View>
              </View>
            ) : (
              <Pressable
                onPress={onOpenSessionStats}
                style={({ pressed, hovered }: PressState) => [
                  styles.statsStrip,
                  {
                    borderColor: p.hairline,
                    backgroundColor: hovered ? p.surfaceHover : p.surface1,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <View style={styles.statsCell}>
                  <Text numberOfLines={1} style={{ color: p.fgSubtle, fontSize: p.fontXs }}>
                    工具
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: toolsFailed > 0 ? p.danger : p.fg,
                      fontSize: p.fontSm,
                      fontWeight: "600",
                      fontVariant: [...TABULAR_NUMS],
                    }}
                  >
                    {toolsValue}
                    {toolsFailed > 0 ? ` (${toolsFailed}错)` : ""}
                  </Text>
                </View>
                <View style={[styles.statsDividerV, { backgroundColor: p.hairline }]} />
                <View style={styles.statsCell}>
                  <Text numberOfLines={1} style={{ color: p.fgSubtle, fontSize: p.fontXs }}>
                    上下文
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: ctxColor,
                      fontSize: p.fontSm,
                      fontWeight: "600",
                      fontVariant: [...TABULAR_NUMS],
                    }}
                  >
                    {typeof ctxPct === "number" ? `${Math.round(ctxPct)}%` : "—"}
                  </Text>
                </View>
                <View style={[styles.statsDividerV, { backgroundColor: p.hairline }]} />
                <View style={styles.statsCell}>
                  <Text numberOfLines={1} style={{ color: p.fgSubtle, fontSize: p.fontXs }}>
                    缓存
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: cacheColor,
                      fontSize: p.fontSm,
                      fontWeight: "600",
                      fontVariant: [...TABULAR_NUMS],
                    }}
                  >
                    {typeof cachePct === "number" ? `${Math.round(cachePct)}%` : "—"}
                  </Text>
                </View>
                <View style={[styles.statsDividerV, { backgroundColor: p.hairline }]} />
                <View style={styles.statsCell}>
                  <Text numberOfLines={1} style={{ color: p.fgSubtle, fontSize: p.fontXs }}>
                    用量
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: p.fg,
                      fontSize: p.fontSm,
                      fontWeight: "600",
                      fontVariant: [...TABULAR_NUMS],
                    }}
                  >
                    {usagePrimary}
                  </Text>
                  {usageSecondary ? (
                    <Text
                      numberOfLines={1}
                      style={{
                        color: p.fgSubtle,
                        fontSize: Math.max(9.5, p.fontXs - 0.5),
                        fontVariant: [...TABULAR_NUMS],
                      }}
                    >
                      {usageSecondary}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            )
          ) : (
            <Text style={{ color: p.fgSubtle, fontSize: p.fontSm }}>
              正在读取会话洞察摘要…
            </Text>
          )}
        </View>
      ) : null}

      {fileActivityStatus === "enabled" ? (
        <Pressable
          testID="cockpit-companion-file-activity"
          onPress={onOpenFileActivity}
          style={({ pressed, hovered }: PressState) => [
            styles.linkRow,
            {
              backgroundColor: hovered ? p.surfaceHover : p.surface1,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <View style={styles.rowLead}>
            <Icon name="Files" size={13} color={p.fgMuted} />
            <Text style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "500" }}>文件活动</Text>
            <Text
              numberOfLines={1}
              style={{
                color: p.fgSubtle,
                fontSize: p.fontXs,
                flex: 1,
                minWidth: 0,
                fontVariant: [...TABULAR_NUMS],
              }}
            >
              {typeof filesTouched === "number" && filesTouched > 0
                ? `· 涉及 ${filesTouched} 个文件`
                : "· 查看 Diff 与读写时间线"}
            </Text>
          </View>
          <View style={styles.rowTrail}>
            <Text style={{ color: p.fgMuted, fontSize: p.fontXs }}>查看</Text>
            <Icon name="ArrowUpRight" size={12} color={p.fgMuted} />
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

export function SubagentHierarchySection({
  node,
  hostId,
  palette: p,
  onOpenAgent,
  onDetachChild,
}: {
  node: TriagedAgentNode;
  hostId: string;
  palette: CockpitPalette;
  onOpenAgent: (agentId: string, hostId: string) => void;
  onDetachChild: (childId: string) => void;
}) {
  const [showAllCompleted, setShowAllCompleted] = useState(false);

  // Contextual flow: zero empty placeholder noise when no parent/child/subagent exists!
  if (
    !node.agent.parentAgentId &&
    node.children.length === 0 &&
    node.providerSubagents.length === 0
  ) {
    return null;
  }

  const activeProviderSubs = node.providerSubagents.filter(
    (sub) => sub.status === "running" || sub.status === "failed",
  );
  const finishedProviderSubs = node.providerSubagents.filter(
    (sub) => sub.status !== "running" && sub.status !== "failed",
  );
  const MAX_FINISHED_COLLAPSED = 3;
  const hiddenFinishedCount = showAllCompleted
    ? 0
    : Math.max(0, finishedProviderSubs.length - MAX_FINISHED_COLLAPSED);
  const visibleProviderSubs = showAllCompleted
    ? [...activeProviderSubs, ...finishedProviderSubs]
    : [...activeProviderSubs, ...finishedProviderSubs.slice(0, MAX_FINISHED_COLLAPSED)];

  const badgeText =
    node.totalSubagentCount > 0
      ? node.runningSubtaskCount > 0
        ? `${node.runningSubtaskCount} 运行 / ${node.totalSubagentCount} 共`
        : `${node.totalSubagentCount} 个子任务`
      : undefined;

  return (
    <View
      style={[styles.section, { borderBottomColor: p.hairline }]}
      testID="cockpit-subagent-section"
    >
      <SectionHeader title="父子 Agent 链路" badge={badgeText} palette={p} />

      {node.agent.parentAgentId ? (
        <Pressable
          onPress={() => onOpenAgent(node.agent.parentAgentId!, hostId)}
          style={({ pressed, hovered }: PressState) => [
            styles.linkRow,
            {
              backgroundColor: hovered ? p.surfaceHover : p.surface1,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <View style={styles.rowLead}>
            <Icon name="CornerLeftUp" size={12} color={p.accent} />
            <Text style={{ color: p.accent, fontSize: p.fontSm, fontWeight: "500" }}>
              回到上级父会话
            </Text>
          </View>
          <Icon name="ArrowUpRight" size={12} color={p.fgSubtle} />
        </Pressable>
      ) : null}

      {node.children.length > 0 ? (
        <View>
          {node.children.map((child, idx) => {
            const tone = bucketToneColor(child.bucket, p);
            return (
              <View
                key={child.agent.id}
                style={[
                  styles.listItem,
                  {
                    borderTopColor: idx === 0 ? "transparent" : p.hairline,
                    borderTopWidth: idx === 0 ? 0 : HAIRLINE,
                  },
                ]}
              >
                <Pressable
                  onPress={() => onOpenAgent(child.agent.id, hostId)}
                  style={({ pressed }: PressState) => [
                    styles.rowLead,
                    { opacity: pressed ? 0.78 : 1 },
                  ]}
                >
                  <StatusSignalDot
                    color={tone}
                    size={5}
                    hollow={child.bucket === "idle" || child.bucket === "dormant"}
                  />
                  <Text
                    numberOfLines={1}
                    style={{
                      color: p.fg,
                      fontSize: p.fontSm,
                      fontWeight: "500",
                      flex: 1,
                      minWidth: 0,
                    }}
                  >
                    {child.agent.title?.trim() || child.agent.id.slice(0, 8)}
                  </Text>
                  <Text style={{ color: tone, fontSize: p.fontXs, flexShrink: 0 }}>
                    {COCKPIT_BUCKET_LABELS[child.bucket]}
                  </Text>
                </Pressable>
                <CockpitChip
                  label="独立"
                  palette={p}
                  onPress={() => onDetachChild(child.agent.id)}
                />
              </View>
            );
          })}
        </View>
      ) : null}

      {visibleProviderSubs.length > 0 ? (
        <View testID="cockpit-provider-subagents">
          {visibleProviderSubs.map((sub, idx) => {
            let subColor = p.fgSubtle;
            let subLabel = "已取消";
            if (sub.status === "running") {
              subColor = p.success;
              subLabel = "运行中";
            } else if (sub.status === "completed") {
              subColor = p.fgMuted;
              subLabel = "已完成";
            } else if (sub.status === "failed") {
              subColor = p.danger;
              subLabel = "失败";
            }
            const detailLine = sub.lastAction || sub.subtitle || sub.description;

            return (
              <View
                key={sub.id}
                style={{
                  paddingVertical: 5,
                  borderTopWidth: idx === 0 && node.children.length === 0 ? 0 : HAIRLINE,
                  borderTopColor: p.hairline,
                  gap: 2,
                }}
              >
                <View style={styles.rowBetween}>
                  <View style={styles.rowLead}>
                    <StatusSignalDot
                      color={subColor}
                      size={5}
                      hollow={sub.status !== "running" && sub.status !== "failed"}
                    />
                    <Text
                      numberOfLines={1}
                      style={{
                        color: p.fg,
                        fontSize: p.fontSm,
                        fontWeight: sub.status === "running" ? "500" : "400",
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      {sub.title}
                    </Text>
                  </View>
                  <Text
                    style={{
                      color: subColor,
                      fontSize: p.fontXs,
                      fontWeight: sub.status === "running" || sub.status === "failed" ? "600" : "400",
                      flexShrink: 0,
                    }}
                  >
                    {subLabel}
                  </Text>
                </View>
                {detailLine ? (
                  <Text
                    numberOfLines={1}
                    style={{
                      color: p.fgSubtle,
                      fontSize: p.fontXs,
                      paddingLeft: 11,
                      fontFamily: p.monoFont,
                    }}
                  >
                    {detailLine}
                  </Text>
                ) : null}
              </View>
            );
          })}
          {hiddenFinishedCount > 0 || (showAllCompleted && finishedProviderSubs.length > MAX_FINISHED_COLLAPSED) ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowAllCompleted((v) => !v)}
              style={({ pressed, hovered }: PressState) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingVertical: 5,
                paddingHorizontal: 6,
                borderRadius: 6,
                backgroundColor: hovered ? p.surfaceHover : "transparent",
                opacity: pressed ? 0.78 : 1,
                alignSelf: "flex-start",
              })}
            >
              <Icon
                name={showAllCompleted ? "ChevronUp" : "ChevronDown"}
                size={11}
                color={p.fgSubtle}
              />
              <Text
                style={{
                  color: p.fgMuted,
                  fontSize: p.fontXs,
                  fontVariant: [...TABULAR_NUMS],
                }}
              >
                {showAllCompleted
                  ? "收起已完成子任务"
                  : `展开其余 ${hiddenFinishedCount} 个已完成子任务`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const REPLY_LINE_HEIGHT = 19;
const REPLY_VERTICAL_PADDING = 10;

export function countVisualLines(text: string, unitsPerLine: number): number {
  if (!text) return 1;
  const paragraphs = text.split("\n");
  let lines = 0;
  const safeUnits = Math.max(12, unitsPerLine);
  for (const para of paragraphs) {
    if (para.length === 0) {
      lines += 1;
      continue;
    }
    let widthUnits = 0;
    for (let i = 0; i < para.length; i += 1) {
      widthUnits += para.charCodeAt(i) > 0x2e80 ? 2 : 1;
    }
    lines += Math.max(1, Math.ceil(widthUnits / safeUnits));
  }
  return Math.max(1, lines);
}

export function estimateMultilineInputHeight(input: {
  text: string;
  measuredHeight: number;
  expanded: boolean;
  compact: boolean;
  panelHeight: number;
  unitsPerLine?: number;
  minHeight?: number;
  maxHeightCap?: number;
}): number {
  const minHeight = input.minHeight ?? 36;
  const baseAutoCap = input.compact ? 160 : 206;
  const baseExpandedCap = input.compact ? 236 : 320;
  let maxAuto =
    input.panelHeight > 0
      ? Math.min(baseAutoCap, Math.max(88, Math.floor(input.panelHeight * 0.32)))
      : baseAutoCap;
  let maxExpanded =
    input.panelHeight > 0
      ? Math.min(baseExpandedCap, Math.max(120, Math.floor(input.panelHeight * 0.5)))
      : baseExpandedCap;

  if (typeof input.maxHeightCap === "number" && Number.isFinite(input.maxHeightCap)) {
    const cap = Math.max(minHeight, Math.floor(input.maxHeightCap));
    maxAuto = Math.min(maxAuto, cap);
    maxExpanded = Math.min(maxExpanded, cap);
  }

  const unitsPerLine = input.unitsPerLine ?? (input.compact ? 30 : 34);
  const visualLines = countVisualLines(input.text, unitsPerLine);
  const estimated = visualLines * REPLY_LINE_HEIGHT + REPLY_VERTICAL_PADDING;
  // On React Native Web, textarea scrollHeight is >= current clientHeight, creating a ratchet
  // that prevents shrinking when deleting lines; ignore measuredHeight feedback on Web!
  const allowMeasured = Platform.OS !== "web" && input.text.length > 0 && input.measuredHeight > 0;
  const measured = allowMeasured ? input.measuredHeight + 4 : 0;
  const natural = Math.max(minHeight, estimated, measured);

  if (input.expanded) {
    const expandedFloor = Math.min(input.compact ? 190 : 250, maxExpanded);
    return Math.min(maxExpanded, Math.max(expandedFloor, natural));
  }
  return Math.min(maxAuto, natural);
}

export interface VanishedQueueEditDraft {
  readonly messageId: string;
  readonly text: string;
  readonly uncertain: boolean;
}

export interface DockLayoutBudgets {
  readonly totalDockMaxHeight: number | undefined;
  readonly useOuterScroll: boolean;
  readonly composerHeight: number;
  readonly queueMaxHeight: number;
  readonly recoveryMaxHeight: number;
}

/**
 * Computes a single unified height budget for the entire bottom dock (recovery tray + queue + composer)
 * so short/compact viewports ALWAYS preserve usable scrolling space for the body & permission cards,
 * while degrading to an outer bounded ScrollView when height is too tight so NO inner tray ever collapses to 0px!
 */
export function computeDockLayoutBudgets(input: {
  text: string;
  measuredHeight: number;
  expanded: boolean;
  compact: boolean;
  panelHeight: number;
  unitsPerLine?: number;
  hasRecovery: boolean;
  hasQueueTray: boolean;
  queueExpanded: boolean;
  isEditingAny: boolean;
  hasVanishedDraft: boolean;
}): DockLayoutBudgets {
  const defaultRecoveryCap = input.compact ? 136 : 176;
  const defaultQueueCap = input.isEditingAny
    ? input.compact
      ? 180
      : 230
    : input.compact
      ? 132
      : 176;

  if (input.panelHeight <= 0) {
    return {
      totalDockMaxHeight: undefined,
      useOuterScroll: false,
      composerHeight: estimateMultilineInputHeight({
        text: input.text,
        measuredHeight: input.measuredHeight,
        expanded: input.expanded,
        compact: input.compact,
        panelHeight: 0,
        unitsPerLine: input.unitsPerLine,
      }),
      queueMaxHeight: defaultQueueCap,
      recoveryMaxHeight: defaultRecoveryCap,
    };
  }

  // Reserve guaranteed space for topBar (~72px) + scrollable body / permission cards (>= 120px)
  const minReservedBodyAndTopBar = input.compact ? 196 : 220;
  const ratioCap = Math.floor(input.panelHeight * (input.compact ? 0.54 : 0.58));
  const totalDockCap = Math.max(
    144,
    Math.min(ratioCap, Math.max(144, input.panelHeight - minReservedBodyAndTopBar)),
  );

  // Fixed non-scrolling chrome inside dockWrap (generous allowance for multiline vanished-draft notice)
  let fixedChrome = 16 + 44; // dockWrap vertical pad + composer box padding & footer toolbar
  if (input.hasRecovery) fixedChrome += 34;
  if (input.hasQueueTray) fixedChrome += input.queueExpanded ? 42 : 34;
  if (input.hasVanishedDraft) fixedChrome += 96;

  const minRecovery = input.hasRecovery ? 72 : 0;
  const minQueue = input.hasQueueTray && input.queueExpanded ? (input.isEditingAny ? 104 : 72) : 0;
  const minTraysTotal = minRecovery + minQueue;
  const minComposer = 36;
  const contentBudget = totalDockCap - fixedChrome;

  // Tight viewport fallback: enable bounded outer ScrollView when content budget is tight
  // OR when a multiline vanished-draft banner sits on a short viewport so the Send bar is NEVER clipped!
  const needsOuterScrollForDraftBanner = input.hasVanishedDraft && input.panelHeight <= 520;
  if (contentBudget < minComposer + minTraysTotal || needsOuterScrollForDraftBanner) {
    const composerHeight = estimateMultilineInputHeight({
      text: input.text,
      measuredHeight: input.measuredHeight,
      expanded: input.expanded,
      compact: input.compact,
      panelHeight: input.panelHeight,
      unitsPerLine: input.unitsPerLine,
      maxHeightCap: input.expanded ? Math.min(180, totalDockCap - 56) : 96,
    });
    return {
      totalDockMaxHeight: totalDockCap,
      useOuterScroll: true,
      composerHeight,
      queueMaxHeight: Math.max(minQueue, Math.min(defaultQueueCap, 128)),
      recoveryMaxHeight: Math.max(minRecovery, Math.min(defaultRecoveryCap, 112)),
    };
  }

  const composerCap = Math.max(minComposer, contentBudget - minTraysTotal);
  const composerHeight = estimateMultilineInputHeight({
    text: input.text,
    measuredHeight: input.measuredHeight,
    expanded: input.expanded,
    compact: input.compact,
    panelHeight: input.panelHeight,
    unitsPerLine: input.unitsPerLine,
    maxHeightCap: composerCap,
  });

  const remainingForTrays = Math.max(minTraysTotal, contentBudget - composerHeight);
  let recoveryMaxHeight = defaultRecoveryCap;
  let queueMaxHeight = defaultQueueCap;

  if (input.hasRecovery && input.hasQueueTray && input.queueExpanded) {
    const extra = Math.max(0, remainingForTrays - minTraysTotal);
    const extraRecovery = Math.floor(extra * 0.45);
    const extraQueue = extra - extraRecovery;
    recoveryMaxHeight = Math.min(defaultRecoveryCap, minRecovery + extraRecovery);
    queueMaxHeight = Math.min(defaultQueueCap, minQueue + extraQueue);
  } else if (input.hasRecovery) {
    recoveryMaxHeight = Math.min(defaultRecoveryCap, Math.max(minRecovery, remainingForTrays));
  } else if (input.hasQueueTray && input.queueExpanded) {
    queueMaxHeight = Math.min(defaultQueueCap, Math.max(minQueue, remainingForTrays));
  }

  return {
    totalDockMaxHeight: totalDockCap,
    useOuterScroll: false,
    composerHeight,
    queueMaxHeight,
    recoveryMaxHeight,
  };
}

export function QueueRecoveryTray({
  items,
  resendingId,
  fillDisabled = false,
  maxHeight,
  compact = false,
  palette: p,
  onFillToReply,
  onResend,
  onDismiss,
}: {
  items: readonly QueueRecoveryItem[];
  resendingId: string | null;
  fillDisabled?: boolean;
  maxHeight?: number;
  compact?: boolean;
  palette: CockpitPalette;
  onFillToReply: (text: string) => void;
  onResend: (item: QueueRecoveryItem) => void;
  onDismiss: (id: string) => void;
}) {
  if (items.length === 0) return null;
  const resolvedMaxHeight = maxHeight ?? (compact ? 136 : 176);

  return (
    <View
      style={[styles.callout, { backgroundColor: p.dangerTint, marginVertical: 0 }]}
      testID="cockpit-queue-recovery-tray"
    >
      <View style={[styles.calloutStripe, { backgroundColor: p.danger }]} />
      <View style={{ paddingLeft: 4, gap: 6 }}>
        <View style={styles.rowLead}>
          <Icon name="AlertTriangle" size={13} color={p.danger} />
          <Text
            style={{
              color: p.danger,
              fontSize: p.fontSm,
              fontWeight: "600",
              fontVariant: [...TABULAR_NUMS],
            }}
          >
            待恢复排队消息（{items.length}）
          </Text>
        </View>

        <ScrollView
          style={{ maxHeight: resolvedMaxHeight }}
          contentContainerStyle={{ gap: 6 }}
        >
          {items.map((item) => {
            const isUncertain = item.status === "uncertain";
            const resending = resendingId === item.id;
            return (
              <View
                key={item.id}
                style={[
                  styles.recoveryCard,
                  {
                    borderColor: isUncertain ? p.warningBorder : p.dangerBorder,
                    backgroundColor: p.surface0,
                  },
                ]}
              >
                <Text
                  style={{
                    color: isUncertain ? p.warning : p.danger,
                    fontSize: p.fontXs,
                    fontWeight: "600",
                  }}
                >
                  {isUncertain
                    ? "发送状态未知（请先核对队列/对话）"
                    : "未重新发送（可安全重发）"}
                </Text>
                {item.reason ? (
                  <Text style={{ color: p.fgMuted, fontSize: p.fontXs }}>{item.reason}</Text>
                ) : null}
                <ScrollView style={{ maxHeight: 90 }}>
                  <Text
                    selectable
                    style={{
                      color: p.fgSecondary,
                      fontSize: p.fontCode,
                      fontFamily: p.monoFont,
                    }}
                  >
                    {item.text}
                  </Text>
                </ScrollView>
                <View style={styles.wrapRow}>
                  <CockpitChip
                    label="填回回复框"
                    disabled={resending || fillDisabled}
                    palette={p}
                    onPress={() => onFillToReply(item.text)}
                  />
                  <CockpitChip
                    label={resending ? "发送中…" : isUncertain ? "核对后仍重新入队" : "重新入队"}
                    disabled={resending}
                    fgColor={isUncertain ? p.warning : p.accentFg}
                    bgColor={isUncertain ? p.warningSoft : p.accent}
                    borderColor={isUncertain ? p.warningBorder : p.accent}
                    palette={p}
                    onPress={() => onResend(item)}
                  />
                  <CockpitChip
                    label="已知晓移除"
                    disabled={resending}
                    fgColor={p.fgMuted}
                    palette={p}
                    onPress={() => onDismiss(item.id)}
                  />
                </View>
              </View>
            );
          })}
        </ScrollView>
      </View>
    </View>
  );
}

export function BackgroundWorkSection({
  backgroundWorkItems,
  palette: p,
  onStopBg,
}: {
  backgroundWorkItems: readonly BackgroundWorkBrief[];
  palette: CockpitPalette;
  onStopBg: (itemId: string) => void;
}) {
  if (backgroundWorkItems.length === 0) return null;

  return (
    <View
      style={[styles.section, { borderBottomColor: p.hairline }]}
      testID="cockpit-background-work-section"
    >
      <SectionHeader
        title="后台任务"
        badge={String(backgroundWorkItems.length)}
        palette={p}
      />
      {backgroundWorkItems.map((bg, idx) => (
        <View
          key={bg.id}
          style={[
            styles.listItem,
            {
              borderTopColor: idx === 0 ? "transparent" : p.hairline,
              borderTopWidth: idx === 0 ? 0 : HAIRLINE,
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={{ color: p.fgSecondary, fontSize: p.fontSm, flex: 1, minWidth: 0 }}
          >
            [{bg.kind}] {bg.label}
          </Text>
          <CockpitChip
            label="停止"
            fgColor={p.danger}
            bgColor={p.dangerSoft}
            borderColor={p.dangerBorder}
            palette={p}
            onPress={() => onStopBg(bg.id)}
          />
        </View>
      ))}
    </View>
  );
}

export function FlowAndSnoozeSection({
  flowTag,
  snoozedUntil,
  isSnoozeExpired = false,
  isDecisionBlocked,
  defaultSnoozeMinutes,
  nowMs,
  palette: p,
  onSelectFlowTag,
  onSnoozeMinutes,
  onClearSnooze,
  onMarkRead,
}: {
  flowTag: FlowTag;
  snoozedUntil: string | null;
  isSnoozeExpired?: boolean;
  isDecisionBlocked: boolean;
  defaultSnoozeMinutes: number;
  nowMs: number;
  palette: CockpitPalette;
  onSelectFlowTag: (tag: FlowTag) => void;
  onSnoozeMinutes: (minutes: number) => void;
  onClearSnooze: () => void;
  onMarkRead?: () => void;
}) {
  const snoozeInfo = snoozedUntil ? formatSnoozeRemainingZh(snoozedUntil, nowMs) : null;

  return (
    <View style={[styles.section, { borderBottomColor: p.hairline }]}>
      <SectionHeader title="流程与稍后" palette={p} />

      <View style={styles.wrapRow}>
        {FLOW_TAGS.map((tag) => {
          const active = flowTag === tag;
          const tagTone = flowTagToneColors(tag, p);
          return (
            <CockpitChip
              key={tag}
              label={FLOW_TAG_LABELS[tag]}
              active={active}
              fgColor={active ? (tag === "none" ? p.fg : tagTone.fg) : p.fgMuted}
              bgColor={active ? (tag === "none" ? p.surfaceSelected : tagTone.bg) : "transparent"}
              borderColor={active ? (tag === "none" ? p.borderSoft : tagTone.border) : p.hairline}
              palette={p}
              onPress={() => onSelectFlowTag(tag)}
            />
          );
        })}
      </View>

      {isDecisionBlocked ? (
        <View
          style={[styles.banner, { backgroundColor: p.warningTint }]}
          testID="cockpit-snooze-decision-blocked"
        >
          <View style={styles.rowLead}>
            <Icon name="ShieldAlert" size={12} color={p.warning} />
            <Text style={{ color: p.warning, fontSize: p.fontXs, flex: 1, minWidth: 0 }}>
              待决策请求不可稍后处理，请先完成审批或作答
            </Text>
          </View>
        </View>
      ) : snoozeInfo ? (
        <View
          style={[styles.banner, { backgroundColor: p.snoozeSoft }]}
          testID="cockpit-snooze-active-banner"
        >
          <View style={styles.rowLead}>
            <Icon name="Clock" size={12} color={p.snooze} />
            <Text
              numberOfLines={1}
              style={{
                color: p.snooze,
                fontSize: p.fontXs,
                fontWeight: "600",
                flex: 1,
                minWidth: 0,
                fontVariant: [...TABULAR_NUMS],
              }}
            >
              已稍后 · {snoozeInfo.fullLabel}
            </Text>
          </View>
          <CockpitChip
            label="取消稍后"
            fgColor={p.snooze}
            bgColor={p.surface0}
            borderColor={p.snoozeBorder}
            palette={p}
            onPress={onClearSnooze}
          />
        </View>
      ) : isSnoozeExpired ? (
        <View
          style={[styles.banner, { backgroundColor: p.warningTint }]}
          testID="cockpit-snooze-expired-banner"
        >
          <View style={styles.rowLead}>
            <Icon name="Clock" size={12} color={p.warning} />
            <Text
              numberOfLines={1}
              style={{
                color: p.warning,
                fontSize: p.fontXs,
                fontWeight: "600",
                flex: 1,
                minWidth: 0,
              }}
            >
              稍后已到期 · 待处理
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
            {onMarkRead ? (
              <CockpitChip
                label="标已读"
                fgColor={p.accent}
                bgColor={p.surface0}
                borderColor={p.accentBorder}
                palette={p}
                onPress={onMarkRead}
              />
            ) : null}
            <CockpitChip
              label="取消稍后"
              fgColor={p.fgSecondary}
              bgColor={p.surface0}
              borderColor={p.borderSoft}
              palette={p}
              onPress={onClearSnooze}
            />
          </View>
        </View>
      ) : null}

      <View style={styles.snoozeRow}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Icon name="Clock" size={12} color={p.fgSubtle} />
          <Text style={{ color: p.fgMuted, fontSize: p.fontXs }}>稍后提醒</Text>
        </View>
        <View
          style={[
            styles.segmentedBar,
            {
              borderColor: p.hairline,
              backgroundColor: p.surface1,
              opacity: isDecisionBlocked ? 0.42 : 1,
            },
          ]}
        >
          {SNOOZE_PRESETS.map((preset) => {
            const isDefault = preset.minutes === defaultSnoozeMinutes;
            return (
              <Pressable
                key={preset.minutes}
                disabled={isDecisionBlocked}
                accessibilityRole="button"
                accessibilityLabel={`稍后 ${preset.label}`}
                onPress={() => onSnoozeMinutes(preset.minutes)}
                style={({ pressed, hovered }: PressState) => [
                  styles.segmentedBtn,
                  {
                    backgroundColor: hovered && !isDecisionBlocked ? p.surfaceHover : "transparent",
                    opacity: pressed && !isDecisionBlocked ? 0.78 : 1,
                  },
                ]}
              >
                <Text
                  style={{
                    color: p.fgSecondary,
                    fontSize: p.fontXs,
                    fontWeight: isDefault ? "600" : "400",
                    fontVariant: [...TABULAR_NUMS],
                  }}
                >
                  {preset.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}

export function CompanionUnavailableNotice({
  unavailableCompanions,
  hasProbeFailed,
  canOpenSettings,
  palette: p,
  onRetryProbe,
  onOpenSettings,
}: {
  unavailableCompanions: readonly string[];
  hasProbeFailed: boolean;
  canOpenSettings: boolean;
  palette: CockpitPalette;
  onRetryProbe: () => void;
  onOpenSettings: () => void;
}) {
  if (unavailableCompanions.length === 0 && !hasProbeFailed) return null;

  return (
    <View
      style={[styles.noticeStrip, { backgroundColor: p.surface1 }]}
      testID="cockpit-companion-unavailable"
    >
      {unavailableCompanions.length > 0 ? (
        <View style={styles.rowLead}>
          <Icon name="Info" size={12} color={p.fgSubtle} />
          <Text style={{ color: p.fgMuted, fontSize: p.fontXs, flex: 1, lineHeight: 16 }}>
            {`「${unavailableCompanions.join("」「")}」当前未启用，对应联动区块已自动隐藏。`}
          </Text>
        </View>
      ) : null}
      {hasProbeFailed ? (
        <View style={styles.rowLead}>
          <Icon name="AlertTriangle" size={12} color={p.warning} />
          <Text style={{ color: p.fgMuted, fontSize: p.fontXs, flex: 1, lineHeight: 16 }}>
            暂未能确认「文件活动 / 会话洞察」启用状态，可点击重试。
          </Text>
        </View>
      ) : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
        {hasProbeFailed ? (
          <CockpitChip label="重新探测" palette={p} onPress={onRetryProbe} />
        ) : null}
        {canOpenSettings && unavailableCompanions.length > 0 ? (
          <CockpitChip
            label="前往功能集开启"
            fgColor={p.accent}
            palette={p}
            onPress={onOpenSettings}
          />
        ) : null}
      </View>
    </View>
  );
}

export function DockedComposerTray({
  agentId,
  text,
  behavior,
  sending,
  compact,
  panelHeight,
  queueItems,
  recoveryItems,
  resendingRecoveryId,
  needsRefresh,
  editingQueue,
  vanishedEditDraft,
  palette: p,
  onChangeText,
  onChangeBehavior,
  onSend,
  onRefreshQueue,
  onStartEditQueue,
  onChangeEditQueueText,
  onCancelEditQueue,
  onSaveEditQueue,
  onBlockedEditTip,
  onPromoteQueue,
  onWithdrawQueue,
  onFillRecoveryToReply,
  onResendRecovery,
  onDismissRecovery,
  onFillVanishedDraftToReply,
  onDismissVanishedDraft,
}: {
  agentId: string;
  text: string;
  behavior: CockpitTurnBehavior;
  sending: boolean;
  compact: boolean;
  panelHeight: number;
  queueItems: readonly QueueItemBrief[];
  recoveryItems: readonly QueueRecoveryItem[];
  resendingRecoveryId: string | null;
  needsRefresh: boolean;
  editingQueue: {
    agentId: string;
    messageId: string;
    text: string;
    saving: boolean;
    gen: number;
  } | null;
  vanishedEditDraft: VanishedQueueEditDraft | null;
  palette: CockpitPalette;
  onChangeText: (text: string) => void;
  onChangeBehavior: (behavior: CockpitTurnBehavior) => void;
  onSend: () => void;
  onRefreshQueue: () => void;
  onStartEditQueue: (item: QueueItemBrief) => void;
  onChangeEditQueueText: (text: string) => void;
  onCancelEditQueue: () => void;
  onSaveEditQueue: () => void;
  onBlockedEditTip: (reason: string) => void;
  onPromoteQueue: (messageId: string) => void;
  onWithdrawQueue: (messageId: string) => void;
  onFillRecoveryToReply: (text: string) => void;
  onResendRecovery: (item: QueueRecoveryItem) => void;
  onDismissRecovery: (id: string) => void;
  onFillVanishedDraftToReply: (text: string) => void;
  onDismissVanishedDraft: () => void;
}) {
  const [focused, setFocused] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [measuredHeight, setMeasuredHeight] = useState(0);
  const [inputWidth, setInputWidth] = useState(0);
  const [queueCollapsed, setQueueCollapsed] = useState(false);
  const [lastAgentId, setLastAgentId] = useState(agentId);

  if (lastAgentId !== agentId) {
    setLastAgentId(agentId);
    setExpanded(false);
    setMeasuredHeight(0);
    setQueueCollapsed(false);
  }

  // Separate in-flight save lock from visible editing row presence so vanished unsaved items NEVER lock collapse!
  const isInFlightQueueSave = Boolean(
    editingQueue && editingQueue.agentId === agentId && editingQueue.saving,
  );
  const hasActiveEditingRow = Boolean(
    editingQueue &&
      editingQueue.agentId === agentId &&
      queueItems.some((q) => q.messageId === editingQueue.messageId),
  );
  const isAgentQueueSaving = isInFlightQueueSave || needsRefresh;
  const hasQueueTray = queueItems.length > 0 || needsRefresh;
  const queueExpanded = !queueCollapsed || hasActiveEditingRow || needsRefresh;

  const canSend = text.trim().length > 0 && !sending;
  const unitsPerLine =
    inputWidth > 60
      ? Math.max(16, Math.floor((inputWidth - 8) / Math.max(6, p.fontSm * 0.56)))
      : compact
        ? 30
        : 34;
  const visualLines = countVisualLines(text, unitsPerLine);
  const budgets = computeDockLayoutBudgets({
    text,
    measuredHeight: text.length > 0 ? measuredHeight : 0,
    expanded,
    compact,
    panelHeight,
    unitsPerLine,
    hasRecovery: recoveryItems.length > 0,
    hasQueueTray,
    queueExpanded,
    isEditingAny: hasActiveEditingRow,
    hasVanishedDraft: Boolean(vanishedEditDraft),
  });

  const dockInner = (
    <>
      {/* 1. Recovery tray anchored directly above queue & composer */}
      <QueueRecoveryTray
        items={recoveryItems}
        resendingId={resendingRecoveryId}
        fillDisabled={sending}
        maxHeight={budgets.recoveryMaxHeight}
        compact={compact}
        palette={p}
        onFillToReply={(recoveredText) => {
          onFillRecoveryToReply(recoveredText);
          setExpanded(true);
        }}
        onResend={onResendRecovery}
        onDismiss={onDismissRecovery}
      />

      {/* 1b. Preserved draft banner when an unsaved queue item is missing from refreshed queue */}
      {vanishedEditDraft ? (
        <View
          testID="cockpit-vanished-queue-draft"
          style={[styles.banner, { backgroundColor: p.warningTint }]}
        >
          <View style={styles.rowLead}>
            <Icon name="Info" size={12} color={p.warning} />
            <Text style={{ color: p.warning, fontSize: p.fontXs, flex: 1, minWidth: 0, lineHeight: 16 }}>
              {vanishedEditDraft.uncertain
                ? "原排队项暂未出现在最新列表中（可能已发送或读取异常），草稿已保留，请先核对再操作"
                : "该排队项已不在最新队列中，未保存草稿已保留"}
            </Text>
          </View>
          <View style={styles.rowTrail}>
            <CockpitChip
              label="填回回复框"
              disabled={sending}
              fgColor={p.accent}
              bgColor={p.surface0}
              palette={p}
              onPress={() => onFillVanishedDraftToReply(vanishedEditDraft.text)}
            />
            <CockpitChip
              label="丢弃"
              fgColor={p.fgMuted}
              bgColor={p.surface0}
              palette={p}
              onPress={onDismissVanishedDraft}
            />
          </View>
        </View>
      ) : null}

      {/* 2. Queued messages docked directly above the quick-reply composer */}
      {hasQueueTray ? (
        <View
          testID="cockpit-docked-queue"
          style={[
            styles.dockQueueBox,
            {
              borderColor: needsRefresh ? p.warningBorder : p.hairline,
              backgroundColor: p.surface1,
            },
          ]}
        >
          <View style={styles.dockQueueHeader}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: queueExpanded }}
              accessibilityLabel={`排队消息 ${queueItems.length} 条`}
              onPress={() => {
                if (hasActiveEditingRow || needsRefresh) return;
                setQueueCollapsed((v) => !v);
              }}
              style={({ pressed }: PressState) => [
                styles.rowLead,
                { opacity: pressed ? 0.78 : 1 },
              ]}
            >
              <Icon
                name={queueExpanded ? "ChevronDown" : "ChevronRight"}
                size={12}
                color={p.fgSubtle}
              />
              <Icon name="ListOrdered" size={12} color={p.fgMuted} />
              <Text
                numberOfLines={1}
                style={{
                  color: p.fgSecondary,
                  fontSize: p.fontXs,
                  fontWeight: "600",
                }}
              >
                排队消息
              </Text>
              <Text
                style={{
                  color: p.fgSubtle,
                  fontSize: p.fontXs,
                  fontWeight: "600",
                  fontVariant: [...TABULAR_NUMS],
                }}
              >
                · {queueItems.length}
              </Text>
            </Pressable>

            {needsRefresh ? (
              <CockpitChip
                label="队列待刷新"
                fgColor={p.warning}
                bgColor={p.warningSoft}
                borderColor={p.warningBorder}
                palette={p}
                onPress={onRefreshQueue}
              />
            ) : null}
          </View>

          {queueExpanded ? (
            <View style={[styles.dockQueueBody, { borderTopColor: p.hairline }]}>
              <ScrollView
                style={{ maxHeight: budgets.queueMaxHeight }}
                contentContainerStyle={{ gap: 6 }}
              >
                {needsRefresh ? (
                  <Text style={{ color: p.warning, fontSize: p.fontXs, lineHeight: 16 }}>
                    队列更新后未能拉取最新列表，已暂时锁定旧条目操作；请点击「队列待刷新」获取最新队列。
                  </Text>
                ) : null}
                {queueItems.map((q, idx) => {
                  const isEditingThis =
                    editingQueue?.agentId === agentId && editingQueue?.messageId === q.messageId;
                  const editHeight = isEditingThis
                    ? estimateMultilineInputHeight({
                        text: editingQueue.text,
                        measuredHeight: 0,
                        expanded: false,
                        compact,
                        panelHeight,
                        minHeight: 54,
                      })
                    : 54;

                  return (
                    <View
                      key={q.messageId}
                      style={[
                        styles.dockQueueItem,
                        {
                          borderTopWidth: idx === 0 ? 0 : HAIRLINE,
                          borderTopColor: p.hairline,
                          paddingTop: idx === 0 ? 0 : 6,
                        },
                      ]}
                    >
                      {isEditingThis ? (
                        <>
                          <TextInput
                            value={editingQueue.text}
                            onChangeText={onChangeEditQueueText}
                            multiline
                            scrollEnabled
                            editable={!editingQueue.saving}
                            style={[
                              styles.queueInput,
                              {
                                height: Math.min(168, editHeight),
                                borderColor: p.accentBorder,
                                backgroundColor: p.surface0,
                                color: p.fg,
                                fontSize: p.fontSm,
                                lineHeight: REPLY_LINE_HEIGHT,
                              },
                            ]}
                          />
                          <View style={styles.dockQueueActionsRow}>
                            <CockpitChip
                              label="取消"
                              disabled={editingQueue.saving}
                              palette={p}
                              onPress={onCancelEditQueue}
                            />
                            <CockpitChip
                              label={editingQueue.saving ? "保存中…" : "保存修改"}
                              disabled={editingQueue.saving || !editingQueue.text.trim()}
                              fgColor={p.accentFg}
                              bgColor={p.accent}
                              borderColor={p.accent}
                              palette={p}
                              onPress={onSaveEditQueue}
                            />
                          </View>
                        </>
                      ) : (
                        <>
                          <View style={styles.dockQueueItemTop}>
                            <Text
                              style={{
                                color: p.fgSubtle,
                                fontSize: p.fontXs,
                                fontWeight: "600",
                                fontVariant: [...TABULAR_NUMS],
                                paddingTop: 1,
                                flexShrink: 0,
                              }}
                            >
                              {idx + 1}.
                            </Text>
                            <Text
                              numberOfLines={3}
                              style={{
                                color: p.fgSecondary,
                                fontSize: p.fontSm,
                                lineHeight: 17,
                                flex: 1,
                                minWidth: 0,
                              }}
                            >
                              {q.text}
                            </Text>
                          </View>
                          <View style={styles.dockQueueActionsRow}>
                            {q.editable && q.rawText !== null ? (
                              <CockpitChip
                                label="编辑"
                                disabled={isAgentQueueSaving}
                                fgColor={p.fgSecondary}
                                bgColor={p.surface0}
                                palette={p}
                                onPress={() => onStartEditQueue(q)}
                              />
                            ) : (
                              <CockpitChip
                                label="不可编辑"
                                accessibilityLabel={q.editBlockedReason || "当前排队项不可就地编辑"}
                                fgColor={p.fgSubtle}
                                bgColor={p.surface0}
                                palette={p}
                                onPress={() =>
                                  onBlockedEditTip(
                                    q.editBlockedReason || "当前排队项或后续队列项不支持无损编辑",
                                  )
                                }
                              />
                            )}
                            <CockpitChip
                              label="插队"
                              disabled={isAgentQueueSaving}
                              fgColor={p.accent}
                              bgColor={p.surface0}
                              palette={p}
                              onPress={() => onPromoteQueue(q.messageId)}
                            />
                            <CockpitChip
                              label="撤回"
                              disabled={isAgentQueueSaving}
                              fgColor={p.danger}
                              bgColor={p.surface0}
                              palette={p}
                              onPress={() => onWithdrawQueue(q.messageId)}
                            />
                          </View>
                        </>
                      )}
                    </View>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* 3. Full-width Auto-Growing & Expandable Quick-Reply Composer (Paseo-native layout) */}
      <View
        testID="cockpit-docked-reply"
        onLayout={(ev) => {
          const w = ev.nativeEvent?.layout?.width;
          if (typeof w === "number" && w > 0) setInputWidth(w - 20);
        }}
        style={[
          styles.dockComposerCard,
          {
            borderColor: focused ? p.accentBorder : p.hairline,
            backgroundColor: p.surface1,
          },
        ]}
      >
        <TextInput
          value={text}
          onChangeText={(next) => {
            if (next.length < text.length || next.length === 0) {
              setMeasuredHeight(0);
            }
            onChangeText(next);
          }}
          onContentSizeChange={(ev) => {
            if (Platform.OS === "web") return;
            const h = ev.nativeEvent?.contentSize?.height;
            if (typeof h === "number" && Number.isFinite(h)) {
              setMeasuredHeight(h);
            }
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          multiline
          scrollEnabled
          editable={!sending}
          placeholder="发送后续指令给当前会话…"
          placeholderTextColor={p.fgSubtle}
          style={[
            styles.dockComposerInput,
            {
              height: budgets.composerHeight,
              color: p.fg,
              fontSize: p.fontSm,
            },
          ]}
        />

        <View style={styles.dockComposerFooter}>
          <View style={styles.dockModeGroup}>
            {REPLY_BEHAVIORS.map((b) => {
              const active = behavior === b.value;
              return (
                <Pressable
                  key={b.value}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => onChangeBehavior(b.value)}
                  style={({ pressed, hovered }: PressState) => [
                    styles.dockModeBtn,
                    {
                      backgroundColor: active
                        ? p.surfaceSelected
                        : hovered
                          ? p.surfaceHover
                          : "transparent",
                      opacity: pressed ? 0.78 : 1,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: active ? p.fg : p.fgSubtle,
                      fontSize: p.fontXs,
                      fontWeight: active ? "600" : "400",
                    }}
                  >
                    {b.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.rowTrail}>
            {visualLines > 1 && text.length > 0 ? (
              <Text
                style={{
                  color: p.fgSubtle,
                  fontSize: p.fontXs,
                  fontVariant: [...TABULAR_NUMS],
                }}
              >
                {visualLines} 行
              </Text>
            ) : null}

            <CockpitIconButton
              icon={expanded ? "Minimize2" : "Maximize2"}
              size="xs"
              tone={expanded ? "active" : "ghost"}
              accessibilityLabel={expanded ? "收起回复框" : "放大回复框"}
              palette={p}
              onPress={() => setExpanded((v) => !v)}
            />

            <Pressable
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityLabel="发送回复"
              onPress={onSend}
              style={({ pressed }: PressState) => [
                styles.dockSendBtn,
                {
                  backgroundColor: canSend ? p.accent : p.surface2,
                  opacity: !canSend ? 0.45 : pressed ? 0.8 : 1,
                  transform: pressed && canSend ? [{ scale: 0.96 }] : undefined,
                },
              ]}
            >
              <Icon name="Send" size={11} color={canSend ? p.accentFg : p.fgSubtle} />
              <Text
                style={{
                  color: canSend ? p.accentFg : p.fgSubtle,
                  fontSize: p.fontXs,
                  fontWeight: "600",
                }}
              >
                {sending ? "发送中…" : "发送"}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </>
  );

  if (budgets.useOuterScroll) {
    return (
      <ScrollView
        testID="cockpit-docked-tray"
        style={{
          borderTopWidth: HAIRLINE,
          borderTopColor: p.hairline,
          backgroundColor: p.surface0,
          maxHeight: budgets.totalDockMaxHeight,
        }}
        contentContainerStyle={{
          paddingHorizontal: 10,
          paddingTop: 7,
          paddingBottom: 9,
          gap: 6,
        }}
      >
        {dockInner}
      </ScrollView>
    );
  }

  return (
    <View
      testID="cockpit-docked-tray"
      style={[
        styles.dockWrap,
        {
          borderTopColor: p.hairline,
          backgroundColor: p.surface0,
          maxHeight: budgets.totalDockMaxHeight,
        },
      ]}
    >
      {dockInner}
    </View>
  );
}
