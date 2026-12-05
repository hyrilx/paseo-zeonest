import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { copyText, Icon } from "@getpaseo/plugin/client/ui";
import { kinds, resolveDisplayPath } from "./activity";
import { Code } from "./code";
import { Action, KindBadge, kindToneColor, type Colors } from "./controls";
import type { Activity, DisplayPath, FileGroup, Turn } from "./types";

const statusLabels: Record<Activity["status"], string> = {
  completed: "已完成",
  running: "进行中",
  failed: "失败",
  canceled: "已取消",
};

const webWrap = Platform.OS === "web" ? ({ overflowWrap: "anywhere" } as const) : {};

export interface ItemActionHandlers {
  onOpenFile?(displayPath: DisplayPath, lineStart?: number, lineEnd?: number): void;
  onInsertReference?(displayPath: DisplayPath, lineStart?: number, lineEnd?: number): void;
  canInsertReference?: boolean;
}

function formatClock(timestamp?: string): { short: string; full: string } {
  if (!timestamp) return { short: "", full: "" };
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return { short: "", full: timestamp };
  return {
    short: date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }),
    full: date.toLocaleString(),
  };
}

function DiffStatPill({
  additions,
  deletions,
  colors,
}: {
  additions?: number;
  deletions?: number;
  colors: Colors;
}) {
  if (!additions && !deletions) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      {additions ? (
        <Text
          style={{
            color: colors.statusSuccess,
            fontSize: 11,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          +{additions}
        </Text>
      ) : null}
      {deletions ? (
        <Text
          style={{
            color: colors.statusDanger,
            fontSize: 11,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          −{deletions}
        </Text>
      ) : null}
    </View>
  );
}

function PathActionBar({
  displayPath,
  allowOpen,
  lineStart,
  lineEnd,
  turn,
  showTurnButton,
  onChooseTurn,
  handlers,
  colors,
  compact,
}: {
  displayPath: DisplayPath;
  allowOpen: boolean;
  lineStart?: number;
  lineEnd?: number;
  turn?: Turn;
  showTurnButton?: boolean;
  onChooseTurn?(): void;
  handlers: ItemActionHandlers;
  colors: Colors;
  compact: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const handleCopyPath = () => {
    const target = displayPath.relativePath ?? displayPath.full;
    void copyText(target).then(
      () => {
        setCopied(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          setCopied(false);
          timerRef.current = null;
        }, 1800);
      },
      () => {},
    );
  };

  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
      {allowOpen && displayPath.inWorkspace && handlers.onOpenFile ? (
        <Action
          colors={colors}
          compact={compact}
          label={"在编辑器中打开 " + displayPath.display}
          text={lineStart ? `打开 L${lineStart}` : "打开文件"}
          icon="ExternalLink"
          onPress={() => handlers.onOpenFile?.(displayPath, lineStart, lineEnd)}
        />
      ) : null}
      <Action
        colors={colors}
        compact={compact}
        label={"复制路径 " + displayPath.display}
        text={copied ? "已复制路径" : "复制路径"}
        icon={copied ? "Check" : "Copy"}
        tone={copied ? colors.statusSuccess : undefined}
        onPress={handleCopyPath}
      />
      {handlers.canInsertReference && handlers.onInsertReference ? (
        <Action
          colors={colors}
          compact={compact}
          label={"引用路径到输入框 " + displayPath.display}
          text="引用"
          icon="AtSign"
          onPress={() => handlers.onInsertReference?.(displayPath, lineStart, lineEnd)}
        />
      ) : null}
      {showTurnButton && turn && onChooseTurn ? (
        <Action
          colors={colors}
          compact={compact}
          label={"查看第 " + turn.number + " 轮的活动"}
          text={"仅看第 " + turn.number + " 轮"}
          icon="CornerUpLeft"
          onPress={onChooseTurn}
        />
      ) : null}
    </View>
  );
}

function ActivityDetailBody({
  item,
  displayPath,
  turn,
  showTurnButton,
  chooseTurn,
  handlers,
  colors,
  compact,
  previewLines,
  defaultWordWrap,
  hidePathHeader = false,
}: {
  item: Activity;
  displayPath: DisplayPath;
  turn?: Turn;
  showTurnButton?: boolean;
  chooseTurn?(): void;
  handlers: ItemActionHandlers;
  colors: Colors;
  compact: boolean;
  previewLines: number;
  defaultWordWrap: boolean;
  hidePathHeader?: boolean;
}) {
  const body = item.diff ?? item.content;
  const clock = formatClock(item.timestamp);
  const allowOpen = !(item.kind === "delete" && item.status === "completed");

  return (
    <View style={{ gap: 6 }}>
      {!hidePathHeader ? (
        <>
          <Text
            selectable
            style={{
              color: colors.foregroundMuted,
              fontSize: 11,
              lineHeight: 16,
              ...webWrap,
            }}
          >
            {item.path}
            {item.movedTo ? ` → ${item.movedTo}` : ""}
          </Text>
          <PathActionBar
            displayPath={displayPath}
            allowOpen={allowOpen}
            lineStart={item.lineStart}
            lineEnd={item.lineEnd}
            turn={turn}
            showTurnButton={showTurnButton}
            onChooseTurn={chooseTurn}
            handlers={handlers}
            colors={colors}
            compact={compact}
          />
        </>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
          {item.tool}
          {clock.full ? " · " + clock.full : ""}
        </Text>
        {hidePathHeader && showTurnButton && turn && chooseTurn ? (
          <Action
            colors={colors}
            compact={compact}
            label={"查看第 " + turn.number + " 轮的活动"}
            text={"仅看第 " + turn.number + " 轮"}
            icon="CornerUpLeft"
            onPress={chooseTurn}
          />
        ) : null}
      </View>

      {item.status !== "completed" ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: item.status === "failed" ? colors.statusDanger : colors.statusWarning,
            borderRadius: 6,
            paddingHorizontal: 8,
            paddingVertical: 6,
            gap: 3,
            overflow: "hidden",
          }}
        >
          <View
            pointerEvents="none"
            style={{
              ...StyleSheet.absoluteFillObject,
              backgroundColor: item.status === "failed" ? colors.statusDanger : colors.statusWarning,
              opacity: 0.08,
            }}
          />
          <Text
            style={{
              color: item.status === "failed" ? colors.statusDanger : colors.statusWarning,
              fontSize: 12,
              fontWeight: "600",
            }}
          >
            {statusLabels[item.status]}的请求，尚不能确认文件变更已完成。
          </Text>
          {item.errorMessage ? (
            <Text selectable style={{ color: colors.foreground, fontSize: 11.5, lineHeight: 16, ...webWrap }}>
              {item.errorMessage}
            </Text>
          ) : null}
        </View>
      ) : null}

      {item.range ? (
        <Text selectable style={{ color: colors.foregroundMuted, fontSize: 11, ...webWrap }}>
          {item.range}
        </Text>
      ) : null}
      {item.note ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 11, ...webWrap }}>{item.note}</Text>
      ) : null}

      {body !== undefined ? (
        <Code
          key={item.id}
          text={body}
          diff={item.diff !== undefined}
          isSnippetDiff={item.isSnippetDiff}
          defaultWordWrap={defaultWordWrap}
          colors={colors}
          previewLines={previewLines}
          compact={compact}
        />
      ) : !item.note ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {item.kind === "read"
            ? "工具未提供查看正文。"
            : item.kind === "delete"
              ? "已记录删除，未提供删除前正文。"
              : "工具未提供正文或可用差异。"}
        </Text>
      ) : null}
    </View>
  );
}

export function ActivityRow({
  item,
  turn,
  workspaceDir,
  colors,
  previewLines,
  defaultWordWrap,
  compact,
  open,
  showTurnBadge,
  toggle,
  chooseTurn,
  handlers,
}: {
  item: Activity;
  turn?: Turn;
  workspaceDir?: string | null;
  colors: Colors;
  previewLines: number;
  defaultWordWrap: boolean;
  compact: boolean;
  open: boolean;
  showTurnBadge: boolean;
  toggle(): void;
  chooseTurn(): void;
  handlers: ItemActionHandlers;
}) {
  const kindMeta = kinds.find((kind) => kind.value === item.kind)!;
  const displayPath = resolveDisplayPath(item.path, workspaceDir);
  const movedDisplay = item.movedTo ? resolveDisplayPath(item.movedTo, workspaceDir).filename : undefined;
  const tone = kindToneColor(item.kind, colors);
  const clock = formatClock(item.timestamp);
  const secondaryMeta = [displayPath.directory, item.rangeShort].filter(Boolean).join(" · ");

  return (
    <View style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={kindMeta.label + " " + item.path}
        aria-expanded={open}
        accessibilityState={{ expanded: open }}
        onPress={toggle}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
          minHeight: compact ? 52 : 44,
          paddingVertical: 7,
          paddingHorizontal: 4,
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          backgroundColor: open
            ? colors.surface1
            : pressed || hovered
              ? colors.surface1
              : "transparent",
        })}
      >
        <Icon
          name={open ? "ChevronDown" : "ChevronRight"}
          size={13}
          color={colors.foregroundMuted}
        />
        <KindBadge kind={item.kind} label={kindMeta.shortLabel} colors={colors} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}
          >
            {displayPath.filename}
            {movedDisplay ? ` → ${movedDisplay}` : ""}
          </Text>
          {secondaryMeta ? (
            <Text
              numberOfLines={1}
              ellipsizeMode="head"
              style={{ color: colors.foregroundMuted, fontSize: 11 }}
            >
              {secondaryMeta}
            </Text>
          ) : null}
        </View>
        <View style={{ alignItems: "flex-end", gap: 2, flexShrink: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <DiffStatPill additions={item.additions} deletions={item.deletions} colors={colors} />
            {item.status !== "completed" ? (
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "600",
                  color: item.status === "failed" ? colors.statusDanger : colors.statusWarning,
                }}
              >
                {statusLabels[item.status]}
              </Text>
            ) : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            {clock.short ? (
              <Text
                style={{
                  color: colors.foregroundMuted,
                  fontSize: 10.5,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {clock.short}
              </Text>
            ) : null}
            {showTurnBadge && turn ? (
              <Text
                style={{
                  color: colors.foregroundMuted,
                  fontSize: 10.5,
                  fontVariant: ["tabular-nums"],
                }}
              >
                轮 {turn.number}
              </Text>
            ) : null}
          </View>
        </View>
      </Pressable>

      {open ? (
        <View
          style={{
            marginLeft: 10,
            marginBottom: 10,
            marginTop: 2,
            paddingLeft: 10,
            paddingRight: 4,
            paddingTop: 6,
            paddingBottom: 4,
            borderLeftWidth: 2,
            borderLeftColor: tone,
            gap: 6,
          }}
        >
          <ActivityDetailBody
            item={item}
            displayPath={displayPath}
            turn={turn}
            showTurnButton
            chooseTurn={chooseTurn}
            handlers={handlers}
            colors={colors}
            compact={compact}
            previewLines={previewLines}
            defaultWordWrap={defaultWordWrap}
          />
        </View>
      ) : null}
    </View>
  );
}

export function FileGroupCard({
  group,
  turnsById,
  colors,
  previewLines,
  defaultWordWrap,
  compact,
  open,
  toggle,
  chooseTurn,
  handlers,
}: {
  group: FileGroup;
  turnsById: ReadonlyMap<string, Turn>;
  colors: Colors;
  previewLines: number;
  defaultWordWrap: boolean;
  compact: boolean;
  open: boolean;
  toggle(): void;
  chooseTurn(turnId: string): void;
  handlers: ItemActionHandlers;
}) {
  const primaryMeta = kinds.find((kind) => kind.value === group.primaryKind)!;
  const tone = kindToneColor(group.primaryKind, colors);
  const movedDisplay = group.movedTo ? resolveDisplayPath(group.movedTo).filename : undefined;
  const reversed = [...group.activities].reverse();
  const defaultStepId =
    reversed.find((item) => item.diff !== undefined)?.id ??
    reversed.find((item) => item.content !== undefined)?.id ??
    reversed[0]?.id ??
    null;
  const [openStepIds, setOpenStepIds] = useState<string[]>(() =>
    defaultStepId ? [defaultStepId] : [],
  );

  const countParts = kinds
    .filter((k) => group.counts[k.value] > 0)
    .map((k) => `${k.shortLabel} ${group.counts[k.value]}`)
    .join(" · ");
  const allowOpen = !(group.primaryKind === "delete" && !group.hasIncomplete);

  const toggleStep = (id: string) => {
    setOpenStepIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  return (
    <View style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          backgroundColor: open ? colors.surface1 : "transparent",
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`文件 ${group.displayPath.display}，${countParts}`}
          aria-expanded={open}
          accessibilityState={{ expanded: open }}
          onPress={toggle}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
            flex: 1,
            minWidth: 0,
            minHeight: compact ? 52 : 46,
            paddingVertical: 7,
            paddingLeft: 4,
            paddingRight: 6,
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
            backgroundColor: pressed || hovered ? colors.surface1 : "transparent",
          })}
        >
          <Icon
            name={open ? "ChevronDown" : "ChevronRight"}
            size={13}
            color={colors.foregroundMuted}
          />
          <KindBadge kind={group.primaryKind} label={primaryMeta.shortLabel} colors={colors} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text
              numberOfLines={1}
              ellipsizeMode="middle"
              style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}
            >
              {group.displayPath.filename}
              {movedDisplay ? ` → ${movedDisplay}` : ""}
            </Text>
            <Text
              numberOfLines={1}
              ellipsizeMode="head"
              style={{ color: colors.foregroundMuted, fontSize: 11 }}
            >
              {[group.displayPath.directory, countParts].filter(Boolean).join(" · ")}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end", gap: 2, flexShrink: 0 }}>
            <DiffStatPill additions={group.additions} deletions={group.deletions} colors={colors} />
            {group.hasFailed ? (
              <Text style={{ color: colors.statusDanger, fontSize: 10.5, fontWeight: "600" }}>
                含失败
              </Text>
            ) : group.hasRunning ? (
              <Text style={{ color: colors.statusWarning, fontSize: 10.5, fontWeight: "600" }}>
                进行中
              </Text>
            ) : (
              <Text
                style={{
                  color: colors.foregroundMuted,
                  fontSize: 10.5,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {group.activities.length} 次
              </Text>
            )}
          </View>
        </Pressable>

        {allowOpen && group.displayPath.inWorkspace && handlers.onOpenFile ? (
          <View style={{ paddingRight: 4 }}>
            <Action
              colors={colors}
              compact={compact}
              label={"快速打开 " + group.displayPath.display}
              text=""
              icon="ExternalLink"
              subtle
              onPress={() =>
                handlers.onOpenFile?.(group.displayPath, group.lineStart, group.lineEnd)
              }
            />
          </View>
        ) : null}
      </View>

      {open ? (
        <View
          style={{
            marginLeft: 10,
            marginBottom: 10,
            marginTop: 2,
            paddingLeft: 10,
            paddingRight: 4,
            paddingTop: 6,
            paddingBottom: 4,
            borderLeftWidth: 2,
            borderLeftColor: tone,
            gap: 8,
          }}
        >
          <Text
            selectable
            style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, ...webWrap }}
          >
            {group.path}
            {group.movedTo ? ` → ${group.movedTo}` : ""}
          </Text>
          <PathActionBar
            displayPath={group.displayPath}
            allowOpen={allowOpen}
            lineStart={group.lineStart}
            lineEnd={group.lineEnd}
            handlers={handlers}
            colors={colors}
            compact={compact}
          />

          {group.activities.length === 1 ? (
            <ActivityDetailBody
              item={group.activities[0]!}
              displayPath={group.displayPath}
              turn={turnsById.get(group.activities[0]!.turnId)}
              showTurnButton
              chooseTurn={() => chooseTurn(group.activities[0]!.turnId)}
              handlers={handlers}
              colors={colors}
              compact={compact}
              previewLines={previewLines}
              defaultWordWrap={defaultWordWrap}
              hidePathHeader
            />
          ) : (
            <View style={{ gap: 6 }}>
              {group.activities.map((step, idx) => {
                const stepMeta = kinds.find((k) => k.value === step.kind)!;
                const stepOpen = openStepIds.includes(step.id);
                const stepTurn = turnsById.get(step.turnId);
                const clock = formatClock(step.timestamp);
                return (
                  <View
                    key={step.id}
                    style={{
                      borderWidth: 1,
                      borderColor: colors.border,
                      borderRadius: 6,
                      backgroundColor: colors.surface0,
                      overflow: "hidden",
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`第 ${idx + 1} 次 ${stepMeta.label} ${step.tool}`}
                      aria-expanded={stepOpen}
                      accessibilityState={{ expanded: stepOpen }}
                      onPress={() => toggleStep(step.id)}
                      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
                        minHeight: compact ? 42 : 34,
                        paddingHorizontal: 8,
                        paddingVertical: 5,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        backgroundColor:
                          stepOpen || pressed || hovered ? colors.surface1 : "transparent",
                      })}
                    >
                      <Icon
                        name={stepOpen ? "ChevronDown" : "ChevronRight"}
                        size={12}
                        color={colors.foregroundMuted}
                      />
                      <KindBadge kind={step.kind} label={stepMeta.shortLabel} colors={colors} />
                      <Text
                        numberOfLines={1}
                        style={{ color: colors.foreground, fontSize: 12, flex: 1, minWidth: 0 }}
                      >
                        {step.rangeShort ? `${step.tool} · ${step.rangeShort}` : step.tool}
                      </Text>
                      <DiffStatPill
                        additions={step.additions}
                        deletions={step.deletions}
                        colors={colors}
                      />
                      {step.status !== "completed" ? (
                        <Text
                          style={{
                            fontSize: 10.5,
                            color:
                              step.status === "failed" ? colors.statusDanger : colors.statusWarning,
                          }}
                        >
                          {statusLabels[step.status]}
                        </Text>
                      ) : null}
                      {stepTurn ? (
                        <Text style={{ color: colors.foregroundMuted, fontSize: 10.5 }}>
                          轮 {stepTurn.number}
                        </Text>
                      ) : null}
                      {clock.short ? (
                        <Text
                          style={{
                            color: colors.foregroundMuted,
                            fontSize: 10.5,
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {clock.short}
                        </Text>
                      ) : null}
                    </Pressable>
                    {stepOpen ? (
                      <View
                        style={{
                          padding: 8,
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: colors.border,
                        }}
                      >
                        <ActivityDetailBody
                          item={step}
                          displayPath={group.displayPath}
                          turn={stepTurn}
                          showTurnButton
                          chooseTurn={() => chooseTurn(step.turnId)}
                          handlers={handlers}
                          colors={colors}
                          compact={compact}
                          previewLines={previewLines}
                          defaultWordWrap={defaultWordWrap}
                          hidePathHeader
                        />
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}
