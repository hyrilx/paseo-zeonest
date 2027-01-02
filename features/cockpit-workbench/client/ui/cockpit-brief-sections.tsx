import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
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
  dockModeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  dockModeGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  dockModeBtn: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
  },
  dockComposerBox: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
    borderWidth: 1,
    borderRadius: 8,
    paddingLeft: 9,
    paddingRight: 5,
    paddingVertical: 4,
  },
  dockInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 26,
    maxHeight: 96,
    paddingVertical: 3,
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
  onOpenSessionStats,
  onOpenFileActivity,
  onRetrySessionStats,
  palette: p,
}: {
  sessionStatsStatus: CompanionProbeStatus;
  fileActivityStatus: CompanionProbeStatus;
  visibleCompanionStats: CompanionSessionStatsSummary | null;
  sessionStatsError: string | null;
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

          {sessionStatsError ? (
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

export function QueueRecoveryTray({
  items,
  resendingId,
  palette: p,
  onFillToReply,
  onResend,
  onDismiss,
}: {
  items: readonly QueueRecoveryItem[];
  resendingId: string | null;
  palette: CockpitPalette;
  onFillToReply: (text: string) => void;
  onResend: (item: QueueRecoveryItem) => void;
  onDismiss: (id: string) => void;
}) {
  if (items.length === 0) return null;

  return (
    <View
      style={[styles.callout, { backgroundColor: p.dangerTint }]}
      testID="cockpit-queue-recovery-tray"
    >
      <View style={[styles.calloutStripe, { backgroundColor: p.danger }]} />
      <View style={{ paddingLeft: 4, gap: 7 }}>
        <View style={styles.rowLead}>
          <Icon name="AlertTriangle" size={13} color={p.danger} />
          <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>
            待恢复排队消息（{items.length}）
          </Text>
        </View>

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
              <ScrollView style={{ maxHeight: 110 }}>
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
                  disabled={resending}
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
      </View>
    </View>
  );
}

export function QueueAndBackgroundSection({
  agentId,
  queueItems,
  backgroundWorkItems,
  needsRefresh,
  editingQueue,
  palette: p,
  onRefresh,
  onStartEdit,
  onChangeEditText,
  onCancelEdit,
  onSaveEdit,
  onBlockedEditTip,
  onPromote,
  onWithdraw,
  onStopBg,
}: {
  agentId: string;
  queueItems: readonly QueueItemBrief[];
  backgroundWorkItems: readonly BackgroundWorkBrief[];
  needsRefresh: boolean;
  editingQueue: {
    agentId: string;
    messageId: string;
    text: string;
    saving: boolean;
    gen: number;
  } | null;
  palette: CockpitPalette;
  onRefresh: () => void;
  onStartEdit: (item: QueueItemBrief) => void;
  onChangeEditText: (text: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onBlockedEditTip: (reason: string) => void;
  onPromote: (messageId: string) => void;
  onWithdraw: (messageId: string) => void;
  onStopBg: (itemId: string) => void;
}) {
  if (queueItems.length === 0 && backgroundWorkItems.length === 0) return null;

  const isAgentQueueSaving =
    (editingQueue?.agentId === agentId && editingQueue.saving) || needsRefresh;

  return (
    <View style={[styles.section, { borderBottomColor: p.hairline }]}>
      <SectionHeader
        title="排队消息与后台任务"
        badge={String(queueItems.length + backgroundWorkItems.length)}
        palette={p}
        trailing={
          needsRefresh ? (
            <CockpitChip
              label="队列待刷新"
              fgColor={p.warning}
              bgColor={p.warningSoft}
              borderColor={p.warningBorder}
              palette={p}
              onPress={onRefresh}
            />
          ) : undefined
        }
      />

      {needsRefresh ? (
        <Text style={{ color: p.warning, fontSize: p.fontXs, lineHeight: 16 }}>
          队列更新后未能拉取最新列表，已暂时锁定旧条目操作；请点击「队列待刷新」获取最新队列。
        </Text>
      ) : null}

      {queueItems.map((q, idx) => {
        const isEditingThis =
          editingQueue?.agentId === agentId && editingQueue?.messageId === q.messageId;
        return (
          <View
            key={q.messageId}
            style={{
              borderTopWidth: idx === 0 ? 0 : HAIRLINE,
              borderTopColor: p.hairline,
              paddingTop: idx === 0 ? 0 : 7,
              gap: 6,
            }}
          >
            {isEditingThis ? (
              <>
                <TextInput
                  value={editingQueue.text}
                  onChangeText={onChangeEditText}
                  multiline
                  editable={!editingQueue.saving}
                  style={[
                    styles.queueInput,
                    {
                      borderColor: p.accentBorder,
                      backgroundColor: p.surface1,
                      color: p.fg,
                      fontSize: p.fontSm,
                    },
                  ]}
                />
                <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
                  <CockpitChip
                    label="取消"
                    disabled={editingQueue.saving}
                    palette={p}
                    onPress={onCancelEdit}
                  />
                  <CockpitChip
                    label={editingQueue.saving ? "保存中…" : "保存修改"}
                    disabled={editingQueue.saving || !editingQueue.text.trim()}
                    fgColor={p.accentFg}
                    bgColor={p.accent}
                    borderColor={p.accent}
                    palette={p}
                    onPress={onSaveEdit}
                  />
                </View>
              </>
            ) : (
              <View style={styles.rowBetween}>
                <Text
                  numberOfLines={2}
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
                <View style={styles.rowTrail}>
                  {q.editable && q.rawText !== null ? (
                    <CockpitChip
                      label="编辑"
                      disabled={isAgentQueueSaving}
                      fgColor={p.fgSecondary}
                      palette={p}
                      onPress={() => onStartEdit(q)}
                    />
                  ) : (
                    <CockpitChip
                      label="不可编辑"
                      accessibilityLabel={q.editBlockedReason || "当前排队项不可就地编辑"}
                      fgColor={p.fgSubtle}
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
                    palette={p}
                    onPress={() => onPromote(q.messageId)}
                  />
                  <CockpitChip
                    label="撤回"
                    disabled={isAgentQueueSaving}
                    fgColor={p.danger}
                    palette={p}
                    onPress={() => onWithdraw(q.messageId)}
                  />
                </View>
              </View>
            )}
          </View>
        );
      })}

      {backgroundWorkItems.map((bg, idx) => (
        <View
          key={bg.id}
          style={[
            styles.listItem,
            {
              borderTopColor: idx === 0 && queueItems.length === 0 ? "transparent" : p.hairline,
              borderTopWidth: idx === 0 && queueItems.length === 0 ? 0 : HAIRLINE,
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
  isDecisionBlocked,
  defaultSnoozeMinutes,
  nowMs,
  palette: p,
  onSelectFlowTag,
  onSnoozeMinutes,
  onClearSnooze,
}: {
  flowTag: FlowTag;
  snoozedUntil: string | null;
  isDecisionBlocked: boolean;
  defaultSnoozeMinutes: number;
  nowMs: number;
  palette: CockpitPalette;
  onSelectFlowTag: (tag: FlowTag) => void;
  onSnoozeMinutes: (minutes: number) => void;
  onClearSnooze: () => void;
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

export function DockedQuickReplyBar({
  text,
  behavior,
  sending,
  palette: p,
  onChangeText,
  onChangeBehavior,
  onSend,
}: {
  text: string;
  behavior: CockpitTurnBehavior;
  sending: boolean;
  palette: CockpitPalette;
  onChangeText: (text: string) => void;
  onChangeBehavior: (behavior: CockpitTurnBehavior) => void;
  onSend: () => void;
}) {
  const [focused, setFocused] = useState(false);
  const canSend = text.trim().length > 0 && !sending;

  return (
    <View
      testID="cockpit-docked-reply"
      style={[
        styles.dockWrap,
        {
          borderTopColor: p.hairline,
          backgroundColor: p.surface0,
        },
      ]}
    >
      <View style={styles.dockModeRow}>
        <Text style={{ color: p.fgSubtle, fontSize: p.fontXs }}>快捷回复</Text>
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
      </View>

      <View
        style={[
          styles.dockComposerBox,
          {
            borderColor: focused ? p.accentBorder : p.hairline,
            backgroundColor: p.surface1,
          },
        ]}
      >
        <TextInput
          value={text}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          multiline
          editable={!sending}
          placeholder="发送后续指令给当前会话…"
          placeholderTextColor={p.fgSubtle}
          style={[styles.dockInput, { color: p.fg, fontSize: p.fontSm }]}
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
  );
}
