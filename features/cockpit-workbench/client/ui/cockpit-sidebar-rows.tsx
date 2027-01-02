import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ProviderSubagentItem } from "../../shared/contracts";
import {
  COCKPIT_BUCKET_LABELS,
  FLOW_TAG_PRIORITY,
  PROJECTLESS_GROUP_LABEL,
  formatCompactCount,
  formatFlowTagLabel,
  formatRelativeTimeZh,
  formatSnoozeRemainingZh,
  isCockpitNodeExplicitlyVisible,
  type ActiveFlowTag,
  type CockpitBucket,
  type CockpitFilterState,
  type TriagedAgentNode,
  type TriagedWorkspaceGroup,
} from "../../shared/triage";
import {
  CockpitIconButton,
  QuietActionMenu,
  StatusSignalDot,
  type PressState,
  type QuietMenuEntry,
} from "./cockpit-primitives";
import {
  TABULAR_NUMS,
  bucketToneColor,
  flowTagToneColors,
  isUrgentBucket,
  urgentRowTint,
  type CockpitPalette,
} from "./cockpit-theme";

export function isActiveBucket(bucket: CockpitBucket): boolean {
  return bucket !== "idle" && bucket !== "dormant";
}

export function getWorkspaceDisplayTitle(group: TriagedWorkspaceGroup): string {
  return (
    group.workspace?.title ||
    group.workspace?.name ||
    group.primaryNode.agent.title ||
    group.workspaceId
  );
}

export function getCleanProjectName(
  projectDisplayName: string,
  workspaceTitle: string,
): string | null {
  const proj = projectDisplayName.trim();
  if (!proj || proj === PROJECTLESS_GROUP_LABEL) return null;
  if (proj.toLowerCase() === workspaceTitle.trim().toLowerCase()) return null;
  return proj;
}

const styles = StyleSheet.create({
  rowShell: {
    borderRadius: 7,
    overflow: "hidden",
    position: "relative",
  },
  urgentStripe: {
    position: "absolute",
    left: 0,
    top: 4,
    bottom: 4,
    width: 2,
    borderRadius: 1,
  },
  rowContent: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 3,
    minWidth: 0,
    position: "relative",
  },
  floatingTrail: {
    position: "absolute",
    top: 4,
    right: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    borderRadius: 6,
    paddingLeft: 4,
  },
  floatingMemberTrail: {
    position: "absolute",
    top: 3,
    right: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    borderRadius: 6,
    paddingLeft: 4,
  },
  rowBetween: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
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
    gap: 3,
    flexShrink: 0,
  },
  indented: {
    paddingLeft: 14,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
  },
  branchInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    minWidth: 0,
    flexShrink: 2,
  },
  diffInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    flexShrink: 0,
  },
  pillRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 4,
    marginTop: 1,
  },
  microPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    maxWidth: "100%",
    flexShrink: 0,
  },
  collapsePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
    flexShrink: 0,
  },
  memberTree: {
    marginLeft: 11,
    marginTop: 1,
    marginBottom: 4,
    paddingLeft: 8,
    borderLeftWidth: 1,
    gap: 2,
  },
  memberRow: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 5,
    gap: 2,
    minWidth: 0,
  },
  subtaskTree: {
    marginLeft: 14,
    marginTop: 2,
    paddingLeft: 8,
    borderLeftWidth: 1,
    gap: 2,
  },
  subtaskRow: {
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 4,
    gap: 2,
    minWidth: 0,
  },
  hoverRail: {
    flexDirection: "row",
    alignItems: "center",
    gap: 1,
    flexShrink: 0,
  },
  menuWrap: {
    marginTop: 4,
    marginLeft: 12,
  },
});

export interface RowActionHandlers {
  onOpenAgent: (node: TriagedAgentNode) => void;
  onOpenChild: (child: TriagedAgentNode) => void;
  onOpenBrief: (node: TriagedAgentNode) => void;
  onToggleParentExpanded: (id: string) => void;
  onToggleRead: (node: TriagedAgentNode) => void;
  onTogglePin: (node: TriagedAgentNode) => void;
  onQuickSnooze: (node: TriagedAgentNode) => void;
  onClearSnooze: (id: string) => void;
  onStop: (id: string) => void;
  onDismissError: (node: TriagedAgentNode) => void;
  onDismissStuck: (node: TriagedAgentNode) => void;
}

export function QuietMetaLine({
  projectName,
  branch,
  diffStat,
  p,
  indented = true,
}: {
  projectName: string | null;
  branch: string | null;
  diffStat: { readonly additions: number; readonly deletions: number } | null | undefined;
  p: CockpitPalette;
  indented?: boolean;
}) {
  const add = diffStat?.additions ?? 0;
  const del = diffStat?.deletions ?? 0;
  const hasDiff = add > 0 || del > 0;
  if (!projectName && !branch && !hasDiff) return null;

  return (
    <View style={[styles.metaRow, indented ? styles.indented : undefined]}>
      {projectName ? (
        <Text
          numberOfLines={1}
          style={{
            color: p.fgSubtle,
            fontSize: p.fontXs,
            flexShrink: 1,
            minWidth: 0,
          }}
        >
          {projectName}
        </Text>
      ) : null}
      {projectName && (branch || hasDiff) ? (
        <Text style={{ color: p.fgSubtle, fontSize: p.fontXs, opacity: 0.6 }}>·</Text>
      ) : null}
      {branch ? (
        <View style={styles.branchInline}>
          <Icon name="GitBranch" size={10} color={p.fgSubtle} />
          <Text
            numberOfLines={1}
            style={{
              color: p.fgSubtle,
              fontSize: p.fontXs,
              fontFamily: p.monoFont,
              flexShrink: 1,
              minWidth: 0,
            }}
          >
            {branch}
          </Text>
        </View>
      ) : null}
      {branch && hasDiff ? (
        <Text style={{ color: p.fgSubtle, fontSize: p.fontXs, opacity: 0.6 }}>·</Text>
      ) : null}
      {hasDiff ? (
        <View style={styles.diffInline}>
          {add > 0 ? (
            <Text
              style={{
                color: p.success,
                fontSize: p.fontXs,
                fontWeight: "600",
                fontVariant: [...TABULAR_NUMS],
              }}
            >
              +{formatCompactCount(add)}
            </Text>
          ) : null}
          {del > 0 ? (
            <Text
              style={{
                color: p.danger,
                fontSize: p.fontXs,
                fontWeight: "600",
                fontVariant: [...TABULAR_NUMS],
              }}
            >
              -{formatCompactCount(del)}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function SubtaskTogglePill({
  node,
  expanded,
  p,
  onToggle,
}: {
  node: TriagedAgentNode;
  expanded: boolean;
  p: CockpitPalette;
  onToggle: () => void;
}) {
  const hasSubagents = node.totalSubagentCount > 0;
  const hasRunningSubtasks = node.runningSubtaskCount > 0 || node.waitingOnChildren;
  if (!hasSubagents && !hasRunningSubtasks) return null;

  const runningCount =
    node.runningSubtaskCount > 0 ? node.runningSubtaskCount : node.waitingOnCount;

  let label: string;
  if (node.waitingOnChildren) {
    label = `等待 ${runningCount} 个子任务`;
  } else if (node.runningSubtaskCount > 0) {
    label = `${node.runningSubtaskCount} 子任务运行中`;
  } else {
    label = `${node.totalSubagentCount} 子任务`;
  }

  let fg = p.fgMuted;
  let bg = p.surface1;
  if (node.childDecisionCount > 0) {
    fg = p.warning;
    bg = p.warningSoft;
  } else if (node.childAlertCount > 0) {
    fg = p.danger;
    bg = p.dangerSoft;
  } else if (hasRunningSubtasks) {
    fg = p.accent;
    bg = p.accentSoft;
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={hasSubagents ? { expanded } : undefined}
      onPress={hasSubagents ? onToggle : undefined}
      disabled={!hasSubagents}
      style={({ pressed }: PressState) => [
        styles.microPill,
        {
          backgroundColor: bg,
          opacity: pressed && hasSubagents ? 0.78 : 1,
        },
      ]}
    >
      {hasSubagents ? (
        <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={10} color={fg} />
      ) : (
        <Icon name="GitFork" size={10} color={fg} />
      )}
      <Text
        numberOfLines={1}
        style={{
          color: fg,
          fontSize: p.fontXs,
          fontWeight: hasRunningSubtasks || node.childDecisionCount > 0 ? "600" : "500",
          fontVariant: [...TABULAR_NUMS],
          flexShrink: 1,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function providerSubagentMeta(
  status: ProviderSubagentItem["status"],
  p: CockpitPalette,
): { color: string; label: string } {
  switch (status) {
    case "running":
      return { color: p.success, label: "运行中" };
    case "completed":
      return { color: p.fgSubtle, label: "完成" };
    case "failed":
      return { color: p.danger, label: "失败" };
    case "canceled":
      return { color: p.fgSubtle, label: "已取消" };
  }
}

type NodeVisibilityFilter = Pick<CockpitFilterState, "showSnoozed" | "provider">;

function collectDescendantFlowTags(
  node: TriagedAgentNode,
  visibilityFilter: NodeVisibilityFilter,
): ActiveFlowTag[] {
  const found = new Set<ActiveFlowTag>();
  const walk = (children: readonly TriagedAgentNode[]) => {
    for (const child of children) {
      if (isCockpitNodeExplicitlyVisible(child, visibilityFilter) && child.receipt.flowTag !== "none") {
        found.add(child.receipt.flowTag);
      }
      if (child.children.length > 0) walk(child.children);
    }
  };
  walk(node.children);
  if (node.receipt.flowTag !== "none") {
    found.delete(node.receipt.flowTag);
  }
  return FLOW_TAG_PRIORITY.filter((tag) => found.has(tag));
}

function SubtaskTree({
  node,
  activeAgentId,
  visibilityFilter,
  p,
  onOpenChild,
}: {
  node: TriagedAgentNode;
  activeAgentId: string | null;
  visibilityFilter: NodeVisibilityFilter;
  p: CockpitPalette;
  onOpenChild: (child: TriagedAgentNode) => void;
}) {
  const visibleChildren = node.children.filter((child) =>
    isCockpitNodeExplicitlyVisible(child, visibilityFilter),
  );
  if (visibleChildren.length === 0 && node.providerSubagents.length === 0) return null;

  return (
    <View style={[styles.subtaskTree, { borderLeftColor: p.hairline }]}>
      {visibleChildren.map((child) => {
        const cTone = bucketToneColor(child.bucket, p);
        const cSelected = child.agent.id === activeAgentId;
        const cActive = isActiveBucket(child.bucket);
        const childFlowLabel = formatFlowTagLabel(child.receipt.flowTag);
        const childFlowColors = flowTagToneColors(child.receipt.flowTag, p);
        return (
          <Pressable
            key={child.agent.id}
            onPress={() => onOpenChild(child)}
            style={({ pressed, hovered }: PressState) => [
              styles.subtaskRow,
              {
                backgroundColor: cSelected
                  ? p.surfaceSelected
                  : hovered
                    ? p.surfaceHover
                    : "transparent",
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <View style={styles.rowBetween}>
              <View style={styles.rowLead}>
                <StatusSignalDot color={cTone} size={5} hollow={!cActive} />
                <Text
                  numberOfLines={1}
                  style={{
                    color: cSelected ? p.fg : p.fgSecondary,
                    fontSize: p.fontSm,
                    fontWeight: cSelected || cActive ? "500" : "400",
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  {child.agent.title || child.agent.id.slice(0, 8)}
                </Text>
              </View>
              <View style={styles.rowTrail}>
                {childFlowLabel ? (
                  <View style={[styles.microPill, { backgroundColor: childFlowColors.bg }]}>
                    <Text style={{ color: childFlowColors.fg, fontSize: p.fontXs, fontWeight: "500" }}>
                      {childFlowLabel}
                    </Text>
                  </View>
                ) : null}
                <Text
                  style={{
                    color: cActive ? cTone : p.fgSubtle,
                    fontSize: p.fontXs,
                    flexShrink: 0,
                  }}
                >
                  {COCKPIT_BUCKET_LABELS[child.bucket]}
                </Text>
              </View>
            </View>
            {cActive ? (
              <Text
                numberOfLines={1}
                style={{ color: p.fgMuted, fontSize: p.fontXs, paddingLeft: 11 }}
              >
                {child.headline}
              </Text>
            ) : null}
          </Pressable>
        );
      })}

      {node.providerSubagents.map((sub) => {
        const meta = providerSubagentMeta(sub.status, p);
        return (
          <View key={sub.id} style={styles.subtaskRow}>
            <View style={styles.rowBetween}>
              <View style={styles.rowLead}>
                <StatusSignalDot
                  color={meta.color}
                  size={5}
                  hollow={sub.status !== "running" && sub.status !== "failed"}
                />
                <Text
                  numberOfLines={1}
                  style={{
                    color: p.fgSecondary,
                    fontSize: p.fontSm,
                    fontWeight: sub.status === "running" ? "500" : "400",
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  {sub.title}
                </Text>
              </View>
              <Text style={{ color: meta.color, fontSize: p.fontXs, flexShrink: 0 }}>
                {meta.label}
              </Text>
            </View>
            {sub.lastAction ? (
              <Text
                numberOfLines={1}
                style={{ color: p.fgSubtle, fontSize: p.fontXs, paddingLeft: 11 }}
              >
                {sub.lastAction}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function buildRowMenuEntries(
  node: TriagedAgentNode,
  handlers: Pick<
    RowActionHandlers,
    | "onStop"
    | "onToggleRead"
    | "onTogglePin"
    | "onQuickSnooze"
    | "onClearSnooze"
    | "onOpenBrief"
    | "onDismissError"
    | "onDismissStuck"
  >,
  onDone: () => void,
): QuietMenuEntry[] {
  const isRunning = node.agent.status === "running" || node.agent.status === "initializing";
  const snoozeBlocked = node.bucket === "decision";
  const hasDismissibleError = node.hasActiveError || Boolean(node.ledger.lastError);
  const hasDismissibleStuck = Boolean(node.stuckReason && node.ledger.activeTurn?.turnId);
  const entries: QuietMenuEntry[] = [];

  if (isRunning) {
    entries.push({
      key: "stop",
      label: "中断运行",
      icon: "Square",
      tone: "danger",
      onPress: () => {
        onDone();
        handlers.onStop(node.agent.id);
      },
    });
  }

  if (hasDismissibleError) {
    entries.push({
      key: "dismiss-error",
      label: "解除出错",
      icon: "CheckCircle2",
      tone: "danger",
      onPress: () => {
        onDone();
        handlers.onDismissError(node);
      },
    });
  }

  if (hasDismissibleStuck) {
    entries.push({
      key: "dismiss-stuck",
      label: "忽略本轮卡滞",
      icon: "AlertTriangle",
      tone: "warning",
      onPress: () => {
        onDone();
        handlers.onDismissStuck(node);
      },
    });
  }

  entries.push({
    key: "read",
    label: node.isUnread ? "标为已读" : "保持未读",
    icon: node.isUnread ? "Check" : "EyeOff",
    tone: node.isUnread ? "accent" : "default",
    onPress: () => {
      onDone();
      handlers.onToggleRead(node);
    },
  });

  entries.push({
    key: "pin",
    label: node.receipt.pinned ? "取消置顶" : "置顶会话",
    icon: "Pin",
    tone: node.receipt.pinned ? "accent" : "default",
    onPress: () => {
      onDone();
      handlers.onTogglePin(node);
    },
  });

  if (snoozeBlocked) {
    entries.push({
      key: "snooze-blocked",
      label: "稍后处理",
      icon: "Clock",
      tone: "warning",
      hint: "待决策禁稍后",
      disabled: true,
      onPress: () => {
        handlers.onQuickSnooze(node);
      },
    });
  } else if (node.isSnoozeExpired) {
    entries.push({
      key: "resnooze",
      label: "再稍后处理",
      icon: "Clock",
      tone: "snooze",
      onPress: () => {
        onDone();
        handlers.onQuickSnooze(node);
      },
    });
    entries.push({
      key: "clear-snooze",
      label: "取消稍后",
      icon: "X",
      onPress: () => {
        onDone();
        handlers.onClearSnooze(node.agent.id);
      },
    });
  } else if (node.isSnoozed) {
    entries.push({
      key: "clear-snooze",
      label: "唤醒（取消稍后）",
      icon: "Clock",
      tone: "snooze",
      onPress: () => {
        onDone();
        handlers.onClearSnooze(node.agent.id);
      },
    });
  } else {
    entries.push({
      key: "snooze",
      label: "稍后处理",
      icon: "Clock",
      onPress: () => {
        onDone();
        handlers.onQuickSnooze(node);
      },
    });
  }

  entries.push({
    key: "brief",
    label: "打开决策简报",
    icon: "PanelRight",
    separatorBefore: true,
    onPress: () => {
      onDone();
      handlers.onOpenBrief(node);
    },
  });

  return entries;
}

/**
 * In-place trailing action rail: swaps over the timestamp on hover with ZERO vertical height change!
 */
function HoverActionRail({
  node,
  p,
  handlers,
}: {
  node: TriagedAgentNode;
  p: CockpitPalette;
  handlers: Pick<
    RowActionHandlers,
    | "onStop"
    | "onToggleRead"
    | "onTogglePin"
    | "onQuickSnooze"
    | "onClearSnooze"
    | "onOpenBrief"
    | "onDismissError"
    | "onDismissStuck"
  >;
}) {
  const isRunning = node.agent.status === "running" || node.agent.status === "initializing";
  const snoozeBlocked = node.bucket === "decision";
  const hasDismissibleError = node.hasActiveError || Boolean(node.ledger.lastError);
  const hasDismissibleStuck = Boolean(node.stuckReason && node.ledger.activeTurn?.turnId);

  return (
    <View style={styles.hoverRail}>
      {isRunning ? (
        <CockpitIconButton
          icon="Square"
          size="xs"
          tone="danger"
          accessibilityLabel="中断运行"
          palette={p}
          onPress={() => handlers.onStop(node.agent.id)}
        />
      ) : null}
      {hasDismissibleError ? (
        <CockpitIconButton
          icon="CheckCircle2"
          size="xs"
          tone="danger"
          accessibilityLabel="解除出错"
          palette={p}
          onPress={() => handlers.onDismissError(node)}
        />
      ) : null}
      {hasDismissibleStuck ? (
        <CockpitIconButton
          icon="AlertTriangle"
          size="xs"
          tone="warning"
          accessibilityLabel="忽略本轮卡滞"
          palette={p}
          onPress={() => handlers.onDismissStuck(node)}
        />
      ) : null}
      <CockpitIconButton
        icon={node.isUnread ? "Check" : "EyeOff"}
        size="xs"
        tone={node.isUnread ? "active" : "ghost"}
        accessibilityLabel={node.isUnread ? "标为已读" : "保持未读"}
        palette={p}
        onPress={() => handlers.onToggleRead(node)}
      />
      <CockpitIconButton
        icon="Pin"
        size="xs"
        tone={node.receipt.pinned ? "active" : "ghost"}
        accessibilityLabel={node.receipt.pinned ? "取消置顶" : "置顶"}
        palette={p}
        onPress={() => handlers.onTogglePin(node)}
      />
      <CockpitIconButton
        icon="Clock"
        size="xs"
        tone={snoozeBlocked ? "warning" : node.isSnoozed ? "snooze" : "ghost"}
        disabled={snoozeBlocked}
        accessibilityLabel={
          snoozeBlocked ? "待决策不可稍后处理" : node.isSnoozed ? "取消稍后" : "稍后处理"
        }
        palette={p}
        onPress={() =>
          node.isSnoozed && !snoozeBlocked
            ? handlers.onClearSnooze(node.agent.id)
            : handlers.onQuickSnooze(node)
        }
      />
      <CockpitIconButton
        icon="PanelRight"
        size="xs"
        tone="ghost"
        accessibilityLabel="打开决策简报"
        palette={p}
        onPress={() => handlers.onOpenBrief(node)}
      />
    </View>
  );
}

function headlineColorFor(bucket: CockpitBucket, p: CockpitPalette): string {
  if (bucket === "decision") return p.warning;
  if (bucket === "alert") return p.danger;
  return p.fgMuted;
}

function MemberSessionRow({
  node,
  workspaceBucket,
  visibilityFilter,
  p,
  compact,
  nowMs,
  isSelected,
  multiSelectMode,
  isChecked,
  subtasksExpanded,
  activeAgentId,
  menuOpen,
  onToggleMenu,
  handlers,
}: {
  node: TriagedAgentNode;
  workspaceBucket: CockpitBucket;
  visibilityFilter: NodeVisibilityFilter;
  p: CockpitPalette;
  compact: boolean;
  nowMs: number;
  isSelected: boolean;
  multiSelectMode: boolean;
  isChecked: boolean;
  subtasksExpanded: boolean;
  activeAgentId: string | null;
  menuOpen: boolean;
  onToggleMenu: () => void;
  handlers: RowActionHandlers;
}) {
  const [hovered, setHovered] = useState(false);
  const mTone = bucketToneColor(node.bucket, p);
  const memberActive = isActiveBucket(node.bucket);
  const snoozeInfo = node.isSnoozed
    ? formatSnoozeRemainingZh(node.receipt.snoozedUntil, nowMs)
    : null;
  const flowLabel = formatFlowTagLabel(node.receipt.flowTag);
  const flowColors = flowTagToneColors(node.receipt.flowTag, p);
  const autoExpandSubtasks =
    subtasksExpanded || node.childDecisionCount > 0 || node.childAlertCount > 0;
  const hiddenChildFlowTags = autoExpandSubtasks
    ? []
    : collectDescendantFlowTags(node, visibilityFilter);
  const showHoverRail = !multiSelectMode && !compact && hovered && !menuOpen;
  const showOverflowTrigger = !multiSelectMode;

  // De-duplicate bucket label: only show trailing status when member differs from workspace bucket or is snoozed
  const trailingStatus = snoozeInfo
    ? snoozeInfo.remainingLabel
    : node.bucket !== workspaceBucket
      ? COCKPIT_BUCKET_LABELS[node.bucket]
      : null;

  let rowBg = "transparent";
  if (isSelected) rowBg = p.surfaceSelected;
  else if (hovered) rowBg = p.surfaceHover;
  else if (isUrgentBucket(node.bucket)) rowBg = urgentRowTint(node.bucket, p) ?? "transparent";

  const solidTrailBg = isSelected ? p.surface2 : p.surface1;

  return (
    <View
      testID={`cockpit-member-row-${node.agent.id}`}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={[styles.memberRow, { backgroundColor: rowBg, position: "relative" }]}
    >
      <Pressable
        accessibilityRole={multiSelectMode ? "checkbox" : "button"}
        accessibilityState={multiSelectMode ? { checked: isChecked } : undefined}
        onPress={() => handlers.onOpenAgent(node)}
        style={({ pressed }: PressState) => ({
          gap: 2,
          opacity: pressed ? 0.78 : 1,
        })}
      >
        <View
          style={[
            styles.rowBetween,
            showOverflowTrigger && !showHoverRail
              ? { paddingRight: compact ? 36 : 24 }
              : undefined,
          ]}
        >
          <View style={styles.rowLead}>
            {multiSelectMode ? (
              <Icon
                name={isChecked ? "CheckSquare" : "Square"}
                size={12}
                color={isChecked ? p.accent : p.fgMuted}
              />
            ) : null}
            <StatusSignalDot
              color={mTone}
              size={5}
              hollow={!memberActive}
              halo={node.bucket === "decision" || node.bucket === "running"}
            />
            <ProviderIcon provider={node.agent.provider} size={11} color={p.fgMuted} />
            <Text
              numberOfLines={1}
              style={{
                color: isSelected || memberActive ? p.fg : p.fgSecondary,
                fontSize: p.fontSm,
                fontWeight: isSelected || memberActive ? "600" : "400",
                flex: 1,
                minWidth: 0,
              }}
            >
              {node.agent.title || node.agent.id.slice(0, 8)}
            </Text>
            {node.receipt.pinned ? <Icon name="Pin" size={10} color={p.accent} /> : null}
          </View>

          {trailingStatus ? (
            <Text
              numberOfLines={1}
              style={{
                color: memberActive ? mTone : p.fgSubtle,
                fontSize: p.fontXs,
                fontWeight: memberActive ? "600" : "400",
                fontVariant: [...TABULAR_NUMS],
                flexShrink: 0,
                opacity: showHoverRail ? 0 : 1,
              }}
            >
              {trailingStatus}
            </Text>
          ) : null}
        </View>

        {memberActive && !node.isSnoozed ? (
          <Text
            numberOfLines={1}
            style={{
              color: headlineColorFor(node.bucket, p),
              fontSize: p.fontXs,
              lineHeight: 15,
              paddingLeft: 14,
            }}
          >
            {node.headline}
          </Text>
        ) : null}
      </Pressable>

      {showOverflowTrigger ? (
        <View
          style={[
            styles.floatingMemberTrail,
            showHoverRail
              ? { backgroundColor: solidTrailBg }
              : { opacity: isSelected || menuOpen || compact ? 0.9 : 0.45 },
          ]}
        >
          {showHoverRail ? <HoverActionRail node={node} p={p} handlers={handlers} /> : null}
          <CockpitIconButton
            icon="MoreHorizontal"
            size="xs"
            tone={menuOpen ? "active" : "ghost"}
            compact={compact}
            accessibilityLabel={`更多会话操作：${node.agent.title || node.agent.id.slice(0, 8)}`}
            palette={p}
            onPress={onToggleMenu}
          />
        </View>
      ) : null}

      {snoozeInfo ||
      node.isSnoozeExpired ||
      flowLabel ||
      hiddenChildFlowTags.length > 0 ||
      node.totalSubagentCount > 0 ||
      node.waitingOnChildren ? (
        <View style={[styles.pillRow, styles.indented]}>
          {snoozeInfo ? (
            <View style={[styles.microPill, { backgroundColor: p.snoozeSoft }]}>
              <Icon name="Clock" size={10} color={p.snooze} />
              <Text
                numberOfLines={1}
                style={{
                  color: p.snooze,
                  fontSize: p.fontXs,
                  fontWeight: "600",
                  fontVariant: [...TABULAR_NUMS],
                }}
              >
                {snoozeInfo.fullLabel}
              </Text>
            </View>
          ) : null}
          {node.isSnoozeExpired ? (
            <View
              testID={`cockpit-snooze-expired-pill-${node.agent.id}`}
              style={[styles.microPill, { backgroundColor: p.warningTint }]}
            >
              <Icon name="Clock" size={10} color={p.warning} />
              <Text
                numberOfLines={1}
                style={{
                  color: p.warning,
                  fontSize: p.fontXs,
                  fontWeight: "600",
                }}
              >
                稍后已到期
              </Text>
            </View>
          ) : null}
          {flowLabel ? (
            <View style={[styles.microPill, { backgroundColor: flowColors.bg }]}>
              <Text style={{ color: flowColors.fg, fontSize: p.fontXs, fontWeight: "500" }}>
                {flowLabel}
              </Text>
            </View>
          ) : null}
          {hiddenChildFlowTags.map((tag) => {
            const cColors = flowTagToneColors(tag, p);
            return (
              <View key={`sub-flow-${tag}`} style={[styles.microPill, { backgroundColor: cColors.bg }]}>
                <Text style={{ color: cColors.fg, fontSize: p.fontXs, fontWeight: "500" }}>
                  子任务 · {formatFlowTagLabel(tag)}
                </Text>
              </View>
            );
          })}
          <SubtaskTogglePill
            node={node}
            expanded={autoExpandSubtasks}
            p={p}
            onToggle={() => handlers.onToggleParentExpanded(node.agent.id)}
          />
        </View>
      ) : null}

      {autoExpandSubtasks ? (
        <SubtaskTree
          node={node}
          activeAgentId={activeAgentId}
          visibilityFilter={visibilityFilter}
          p={p}
          onOpenChild={handlers.onOpenChild}
        />
      ) : null}

      {menuOpen ? (
        <View style={styles.menuWrap}>
          <QuietActionMenu
            palette={p}
            entries={buildRowMenuEntries(node, handlers, onToggleMenu)}
          />
        </View>
      ) : null}
    </View>
  );
}

export function WorkspaceRow({
  group,
  visibilityFilter,
  p,
  compact,
  nowMs,
  activeAgentId,
  multiSelectMode,
  selectedAgentIds,
  expandedParentIds,
  isExpanded,
  openMenuKey,
  onToggleMenuKey,
  onToggleExpand,
  handlers,
}: {
  group: TriagedWorkspaceGroup;
  visibilityFilter: NodeVisibilityFilter;
  p: CockpitPalette;
  compact: boolean;
  nowMs: number;
  activeAgentId: string | null;
  multiSelectMode: boolean;
  selectedAgentIds: readonly string[];
  expandedParentIds: readonly string[];
  isExpanded: boolean;
  openMenuKey: string | null;
  onToggleMenuKey: (key: string) => void;
  onToggleExpand: () => void;
  handlers: RowActionHandlers;
}) {
  const [hovered, setHovered] = useState(false);

  const wsTitle = getWorkspaceDisplayTitle(group);
  const projectName = getCleanProjectName(group.projectDisplayName, wsTitle);
  const branch = group.workspace?.branch ?? null;
  const diffStat = group.workspace?.diffStat;
  const tone = bucketToneColor(group.bucket, p);
  const activeWs = isActiveBucket(group.bucket);
  const urgent = isUrgentBucket(group.bucket);
  const isSingleMember = group.members.length === 1;
  const primary = group.primaryNode;

  if (isSingleMember) {
    const isSelected = primary.agent.id === activeAgentId;
    const isChecked = selectedAgentIds.includes(primary.agent.id);
    const snoozeInfo = primary.isSnoozed
      ? formatSnoozeRemainingZh(primary.receipt.snoozedUntil, nowMs)
      : null;
    const flowLabel = formatFlowTagLabel(primary.receipt.flowTag);
    const flowColors = flowTagToneColors(primary.receipt.flowTag, p);
    const subtasksExpanded =
      expandedParentIds.includes(primary.agent.id) ||
      primary.childDecisionCount > 0 ||
      primary.childAlertCount > 0;
    const hiddenChildFlowTags = subtasksExpanded
      ? []
      : collectDescendantFlowTags(primary, visibilityFilter);
    const menuKey = `agent:${primary.agent.id}`;
    const menuOpen = openMenuKey === menuKey;
    const showHoverRail = !multiSelectMode && !compact && hovered && !menuOpen;
    const showOverflowTrigger = !multiSelectMode;

    let bg = "transparent";
    if (isSelected) bg = p.surfaceSelected;
    else if (hovered) bg = p.surfaceHover;
    else if (urgent) bg = urgentRowTint(group.bucket, p) ?? "transparent";

    const solidTrailBg = isSelected ? p.surface2 : p.surface1;

    return (
      <View
        testID={`cockpit-ws-row-${group.workspaceId}`}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        style={[styles.rowShell, { backgroundColor: bg }]}
      >
        {urgent ? <View style={[styles.urgentStripe, { backgroundColor: tone }]} /> : null}
        <View style={[styles.rowContent, urgent ? { paddingLeft: 10 } : undefined]}>
          <Pressable
            accessibilityRole={multiSelectMode ? "checkbox" : "button"}
            accessibilityState={multiSelectMode ? { checked: isChecked } : undefined}
            onPress={() => handlers.onOpenAgent(primary)}
            style={({ pressed }: PressState) => ({
              gap: 3,
              opacity: pressed ? 0.78 : 1,
            })}
          >
            <View
              style={[
                styles.rowBetween,
                showOverflowTrigger && !showHoverRail
                  ? { paddingRight: compact ? 36 : 24 }
                  : undefined,
              ]}
            >
              <View style={styles.rowLead}>
                {multiSelectMode ? (
                  <Icon
                    name={isChecked ? "CheckSquare" : "Square"}
                    size={13}
                    color={isChecked ? p.accent : p.fgMuted}
                  />
                ) : null}
                <StatusSignalDot
                  color={tone}
                  size={6}
                  hollow={!activeWs}
                  halo={group.bucket === "decision" || group.bucket === "running"}
                />
                <Text
                  numberOfLines={1}
                  style={{
                    color: group.bucket === "dormant" && !isSelected ? p.fgMuted : p.fg,
                    fontSize: p.fontBase,
                    fontWeight: isSelected || activeWs ? "600" : "500",
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  {wsTitle}
                </Text>
                {primary.receipt.pinned ? <Icon name="Pin" size={10} color={p.accent} /> : null}
              </View>

              <Text
                style={{
                  color: p.fgSubtle,
                  fontSize: p.fontXs,
                  fontVariant: [...TABULAR_NUMS],
                  flexShrink: 0,
                  opacity: showHoverRail ? 0 : 1,
                }}
              >
                {formatRelativeTimeZh(primary.agent.lastActivityAt, nowMs)}
              </Text>
            </View>

            <QuietMetaLine
              projectName={projectName}
              branch={branch}
              diffStat={diffStat}
              p={p}
            />

            {activeWs && !primary.isSnoozed ? (
              <Text
                numberOfLines={2}
                style={[
                  styles.indented,
                  {
                    color: headlineColorFor(primary.bucket, p),
                    fontSize: p.fontSm,
                    lineHeight: 16,
                  },
                ]}
              >
                {primary.headline}
              </Text>
            ) : null}
          </Pressable>

          {showOverflowTrigger ? (
            <View
              style={[
                styles.floatingTrail,
                showHoverRail
                  ? { backgroundColor: solidTrailBg }
                  : { opacity: isSelected || menuOpen || compact ? 0.9 : 0.45 },
              ]}
            >
              {showHoverRail ? <HoverActionRail node={primary} p={p} handlers={handlers} /> : null}
              <CockpitIconButton
                icon="MoreHorizontal"
                size="xs"
                tone={menuOpen ? "active" : "ghost"}
                compact={compact}
                accessibilityLabel={`更多工作区操作：${wsTitle}`}
                palette={p}
                onPress={() => onToggleMenuKey(menuKey)}
              />
            </View>
          ) : null}

          {snoozeInfo ||
          primary.isSnoozeExpired ||
          flowLabel ||
          hiddenChildFlowTags.length > 0 ||
          primary.totalSubagentCount > 0 ||
          primary.waitingOnChildren ? (
            <View style={[styles.pillRow, styles.indented]}>
              {snoozeInfo ? (
                <View style={[styles.microPill, { backgroundColor: p.snoozeSoft }]}>
                  <Icon name="Clock" size={10} color={p.snooze} />
                  <Text
                    numberOfLines={1}
                    style={{
                      color: p.snooze,
                      fontSize: p.fontXs,
                      fontWeight: "600",
                      fontVariant: [...TABULAR_NUMS],
                    }}
                  >
                    稍后 · {snoozeInfo.fullLabel}
                  </Text>
                </View>
              ) : null}
              {primary.isSnoozeExpired ? (
                <View
                  testID={`cockpit-snooze-expired-pill-${primary.agent.id}`}
                  style={[styles.microPill, { backgroundColor: p.warningTint }]}
                >
                  <Icon name="Clock" size={10} color={p.warning} />
                  <Text
                    numberOfLines={1}
                    style={{
                      color: p.warning,
                      fontSize: p.fontXs,
                      fontWeight: "600",
                    }}
                  >
                    稍后已到期
                  </Text>
                </View>
              ) : null}
              {flowLabel ? (
                <View style={[styles.microPill, { backgroundColor: flowColors.bg }]}>
                  <Text style={{ color: flowColors.fg, fontSize: p.fontXs, fontWeight: "500" }}>
                    {flowLabel}
                  </Text>
                </View>
              ) : null}
              {hiddenChildFlowTags.map((tag) => {
                const cColors = flowTagToneColors(tag, p);
                return (
                  <View key={`sub-flow-${tag}`} style={[styles.microPill, { backgroundColor: cColors.bg }]}>
                    <Text style={{ color: cColors.fg, fontSize: p.fontXs, fontWeight: "500" }}>
                      子任务 · {formatFlowTagLabel(tag)}
                    </Text>
                  </View>
                );
              })}
              <SubtaskTogglePill
                node={primary}
                expanded={subtasksExpanded}
                p={p}
                onToggle={() => handlers.onToggleParentExpanded(primary.agent.id)}
              />
            </View>
          ) : null}

          {subtasksExpanded ? (
            <SubtaskTree
              node={primary}
              activeAgentId={activeAgentId}
              visibilityFilter={visibilityFilter}
              p={p}
              onOpenChild={handlers.onOpenChild}
            />
          ) : null}

          {menuOpen ? (
            <View style={styles.menuWrap}>
              <QuietActionMenu
                palette={p}
                entries={buildRowMenuEntries(primary, handlers, () => onToggleMenuKey(menuKey))}
              />
            </View>
          ) : null}
        </View>
      </View>
    );
  }

  // Multi-agent Workspace: clicking lead opens highest-urgency primaryNode directly (or expands in multi-select);
  // dedicated trailing `N 会话 ▾` button toggles inline member rows cleanly!
  const selectedMemberCount = multiSelectMode
    ? group.members.filter((m) => selectedAgentIds.includes(m.agent.id)).length
    : 0;
  const headerBg = hovered
    ? p.surfaceHover
    : urgent
      ? (urgentRowTint(group.bucket, p) ?? "transparent")
      : "transparent";

  return (
    <View
      testID={`cockpit-ws-row-${group.workspaceId}`}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={[styles.rowShell, { backgroundColor: headerBg }]}
    >
      {urgent ? <View style={[styles.urgentStripe, { backgroundColor: tone }]} /> : null}
      <View style={[styles.rowContent, urgent ? { paddingLeft: 10 } : undefined]}>
        <View style={styles.rowBetween}>
          <Pressable
            accessibilityRole="button"
            onPress={() => (multiSelectMode ? onToggleExpand() : handlers.onOpenAgent(primary))}
            style={({ pressed }: PressState) => [
              styles.rowLead,
              { opacity: pressed ? 0.78 : 1 },
            ]}
          >
            <StatusSignalDot
              color={tone}
              size={6}
              hollow={!activeWs}
              halo={group.bucket === "decision" || group.bucket === "running"}
            />
            <Text
              numberOfLines={1}
              style={{
                color: group.bucket === "dormant" ? p.fgMuted : p.fg,
                fontSize: p.fontBase,
                fontWeight: activeWs ? "600" : "500",
                flex: 1,
                minWidth: 0,
              }}
            >
              {wsTitle}
            </Text>
            {group.hasPinned ? <Icon name="Pin" size={10} color={p.accent} /> : null}
          </Pressable>

          <View style={styles.rowTrail}>
            {!isExpanded && selectedMemberCount > 0 ? (
              <View style={[styles.microPill, { backgroundColor: p.accentSoft }]}>
                <Text
                  style={{
                    color: p.accent,
                    fontSize: p.fontXs,
                    fontWeight: "600",
                    fontVariant: [...TABULAR_NUMS],
                  }}
                >
                  已选 {selectedMemberCount}
                </Text>
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: isExpanded }}
              accessibilityLabel={`${wsTitle} ${group.members.length} 会话`}
              onPress={onToggleExpand}
              style={({ pressed, hovered: pillHovered }: PressState) => [
                styles.collapsePill,
                {
                  backgroundColor: pillHovered ? p.surfaceHover : p.surface1,
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <Text
                style={{
                  color: activeWs ? p.fgSecondary : p.fgMuted,
                  fontSize: p.fontXs,
                  fontWeight: "500",
                  fontVariant: [...TABULAR_NUMS],
                }}
              >
                {group.members.length} 会话
              </Text>
              <Icon
                name={isExpanded ? "ChevronDown" : "ChevronRight"}
                size={10}
                color={p.fgSubtle}
              />
            </Pressable>

            <Text
              style={{
                color: p.fgSubtle,
                fontSize: p.fontXs,
                fontVariant: [...TABULAR_NUMS],
              }}
            >
              {formatRelativeTimeZh(group.latestActivityAt, nowMs)}
            </Text>
          </View>
        </View>

        <QuietMetaLine
          projectName={projectName}
          branch={branch}
          diffStat={diffStat}
          p={p}
        />

        {!isExpanded &&
        (group.flowTags.length > 0 ||
          group.runningSubtaskCount > 0 ||
          group.snoozedCount > 0 ||
          group.snoozeExpiredCount > 0) ? (
          <View
            style={[styles.pillRow, styles.indented]}
            testID={`cockpit-ws-collapsed-badges-${group.workspaceId}`}
          >
            {group.snoozeExpiredCount > 0 ? (
              <View style={[styles.microPill, { backgroundColor: p.warningTint }]}>
                <Icon name="Clock" size={10} color={p.warning} />
                <Text
                  style={{
                    color: p.warning,
                    fontSize: p.fontXs,
                    fontWeight: "600",
                    fontVariant: [...TABULAR_NUMS],
                  }}
                >
                  {group.snoozeExpiredCount > 1
                    ? `稍后到期 · ${group.snoozeExpiredCount}`
                    : "稍后到期"}
                </Text>
              </View>
            ) : null}
            {group.flowTags.map((tag) => {
              const tagColors = flowTagToneColors(tag, p);
              const count = group.flowTagCounts[tag] ?? 1;
              return (
                <View
                  key={tag}
                  style={[styles.microPill, { backgroundColor: tagColors.bg }]}
                >
                  <Text
                    style={{
                      color: tagColors.fg,
                      fontSize: p.fontXs,
                      fontWeight: "500",
                      fontVariant: [...TABULAR_NUMS],
                    }}
                  >
                    {count > 1 ? `${formatFlowTagLabel(tag)} · ${count}` : formatFlowTagLabel(tag)}
                  </Text>
                </View>
              );
            })}
            {group.snoozedCount > 0 ? (
              <View style={[styles.microPill, { backgroundColor: p.snoozeSoft }]}>
                <Icon name="Clock" size={10} color={p.snooze} />
                <Text
                  style={{
                    color: p.snooze,
                    fontSize: p.fontXs,
                    fontWeight: "600",
                    fontVariant: [...TABULAR_NUMS],
                  }}
                >
                  {group.snoozedCount > 1 ? `稍后 · ${group.snoozedCount}` : "稍后"}
                </Text>
              </View>
            ) : null}
            {group.runningSubtaskCount > 0 ? (
              <View style={[styles.microPill, { backgroundColor: p.accentSoft }]}>
                <Icon name="GitFork" size={10} color={p.accent} />
                <Text
                  style={{
                    color: p.accent,
                    fontSize: p.fontXs,
                    fontWeight: "600",
                    fontVariant: [...TABULAR_NUMS],
                  }}
                >
                  {group.runningSubtaskCount} 子任务运行中
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {isExpanded ? (
        <View style={[styles.memberTree, { borderLeftColor: p.hairline }]}>
          {group.members.map((member) => {
            const memberMenuKey = `agent:${member.agent.id}`;
            return (
              <MemberSessionRow
                key={member.agent.id}
                node={member}
                workspaceBucket={group.bucket}
                visibilityFilter={visibilityFilter}
                p={p}
                compact={compact}
                nowMs={nowMs}
                isSelected={member.agent.id === activeAgentId}
                multiSelectMode={multiSelectMode}
                isChecked={selectedAgentIds.includes(member.agent.id)}
                subtasksExpanded={expandedParentIds.includes(member.agent.id)}
                activeAgentId={activeAgentId}
                menuOpen={openMenuKey === memberMenuKey}
                onToggleMenu={() => onToggleMenuKey(memberMenuKey)}
                handlers={handlers}
              />
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
