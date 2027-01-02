import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PendingPermissionItem } from "../../shared/contracts";
import {
  areQuestionsAnswered,
  buildQuestionFormAnswers,
  isQuestionAnswered,
  questionShowsTextInput,
  shouldSubmitEmptyOnDismiss,
  type QuestionFormItem,
} from "../../shared/questions";
import { CockpitChip, type PressState } from "./cockpit-primitives";
import { TABULAR_NUMS, type CockpitPalette } from "./cockpit-theme";

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 7,
    padding: 9,
    gap: 7,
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
  wrapRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
  },
  kindPill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 5,
    flexShrink: 0,
  },
  codeBox: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    maxHeight: 160,
  },
  planBox: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    maxHeight: 180,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
    flexShrink: 1,
    maxWidth: "100%",
  },
  actionBtnText: {
    fontWeight: "600",
    flexShrink: 1,
  },
  questionOption: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 7,
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  customInput: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
});

function resolveKindMeta(
  kind: PendingPermissionItem["kind"],
  p: CockpitPalette,
): { label: string; fg: string; bg: string } {
  switch (kind) {
    case "question":
      return { label: "提问", fg: p.info, bg: p.infoSoft };
    case "plan":
      return { label: "计划", fg: p.accent, bg: p.accentSoft };
    case "mode":
      return { label: "模式", fg: p.snooze, bg: p.snoozeSoft };
    default:
      return { label: "权限", fg: p.warning, bg: p.warningSoft };
  }
}

export function PermissionDecisionCard({
  agentId,
  perm,
  palette: p,
  onAction,
  onOpenNative,
}: {
  agentId: string;
  perm: PendingPermissionItem;
  palette: CockpitPalette;
  onAction: (
    behavior: "allow" | "deny",
    selectedActionId?: string,
    updatedInput?: Record<string, unknown>,
    message?: string,
  ) => void;
  onOpenNative: () => void;
}) {
  const isSubmitted = perm.submittedAt !== null;
  const kindMeta = resolveKindMeta(perm.kind, p);
  const hasStructuredQuestions = Boolean(
    !perm.requiresNativeUi && perm.questions && perm.questions.length > 0,
  );

  return (
    <View
      style={[
        styles.card,
        {
          borderColor: p.hairline,
          backgroundColor: p.surface0,
        },
      ]}
    >
      <View style={styles.rowBetween}>
        <View style={styles.rowLead}>
          <View style={[styles.kindPill, { backgroundColor: kindMeta.bg }]}>
            <Text style={{ color: kindMeta.fg, fontSize: p.fontXs, fontWeight: "600" }}>
              {kindMeta.label}
            </Text>
          </View>
          <Text
            numberOfLines={2}
            style={{
              color: p.fg,
              fontSize: p.fontSm,
              fontWeight: "600",
              flex: 1,
              minWidth: 0,
            }}
          >
            {perm.title || perm.name}
          </Text>
        </View>
        {isSubmitted ? (
          <Text style={{ color: p.accent, fontSize: p.fontXs, fontWeight: "600", flexShrink: 0 }}>
            已发送，待确认
          </Text>
        ) : null}
      </View>

      {perm.commandOrTarget ? (
        <ScrollView style={[styles.codeBox, { backgroundColor: p.surface1 }]}>
          <Text
            selectable
            style={{
              color: p.fgSecondary,
              fontSize: p.fontCode,
              fontFamily: p.monoFont,
              lineHeight: 17,
            }}
          >
            {perm.commandOrTarget}
          </Text>
        </ScrollView>
      ) : null}

      {perm.planText ? (
        <ScrollView style={[styles.planBox, { backgroundColor: p.surface1 }]}>
          <Text selectable style={{ color: p.fgSecondary, fontSize: p.fontSm, lineHeight: 18 }}>
            {perm.planText}
          </Text>
        </ScrollView>
      ) : null}

      {perm.description && !hasStructuredQuestions ? (
        <Text style={{ color: p.fgMuted, fontSize: p.fontSm, lineHeight: 17 }}>
          {perm.description}
        </Text>
      ) : null}

      {hasStructuredQuestions && perm.questions ? (
        <InPlaceQuestionForm
          key={`${agentId}:${perm.id}:${JSON.stringify(perm.questions)}`}
          questions={perm.questions}
          disabled={isSubmitted}
          palette={p}
          onSubmitAnswers={(answers) => onAction("allow", undefined, { answers })}
          onDismiss={(answersOnOptionalSkip) => {
            if (answersOnOptionalSkip !== null) {
              onAction("allow", undefined, { answers: answersOnOptionalSkip });
            } else {
              onAction("deny", undefined, undefined, "Dismissed by user");
            }
          }}
        />
      ) : (
        <PermissionActionRow
          perm={perm}
          isSubmitted={isSubmitted}
          palette={p}
          onAction={onAction}
          onOpenNative={onOpenNative}
        />
      )}
    </View>
  );
}

function PermissionActionRow({
  perm,
  isSubmitted,
  palette: p,
  onAction,
  onOpenNative,
}: {
  perm: PendingPermissionItem;
  isSubmitted: boolean;
  palette: CockpitPalette;
  onAction: (behavior: "allow" | "deny", selectedActionId?: string) => void;
  onOpenNative: () => void;
}) {
  if (perm.requiresNativeUi) {
    return (
      <View style={styles.wrapRow}>
        <Pressable
          onPress={onOpenNative}
          style={({ pressed }: PressState) => [
            styles.actionBtn,
            {
              borderColor: p.accent,
              backgroundColor: p.accent,
              opacity: pressed ? 0.8 : 1,
              transform: pressed ? [{ scale: 0.97 }] : undefined,
            },
          ]}
        >
          <Icon name="ArrowUpRight" size={12} color={p.accentFg} />
          <Text style={[styles.actionBtnText, { color: p.accentFg, fontSize: p.fontSm }]}>
            {perm.commandTruncated || perm.planText
              ? "内容过长，前往原生会话核对"
              : "前往原生会话作答"}
          </Text>
        </Pressable>
        <Pressable
          disabled={isSubmitted}
          onPress={() => onAction("deny")}
          style={({ pressed }: PressState) => [
            styles.actionBtn,
            {
              borderColor: p.dangerBorder,
              backgroundColor: p.dangerSoft,
              opacity: isSubmitted ? 0.45 : pressed ? 0.8 : 1,
              transform: pressed && !isSubmitted ? [{ scale: 0.97 }] : undefined,
            },
          ]}
        >
          <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>拒绝</Text>
        </Pressable>
      </View>
    );
  }

  if (perm.actions && perm.actions.length > 0) {
    return (
      <View style={styles.wrapRow}>
        {perm.actions.map((act) => {
          const isDanger = act.variant === "danger" || act.behavior === "deny";
          const isPrimary = !isDanger && (act.variant === "primary" || act.behavior === "allow");
          const bg = isPrimary ? p.accent : isDanger ? p.dangerSoft : p.surface1;
          const border = isPrimary ? p.accent : isDanger ? p.dangerBorder : p.hairline;
          const fg = isPrimary ? p.accentFg : isDanger ? p.danger : p.fg;

          return (
            <Pressable
              key={act.id}
              disabled={isSubmitted}
              onPress={() => onAction(act.behavior, act.id)}
              style={({ pressed }: PressState) => [
                styles.actionBtn,
                {
                  borderColor: border,
                  backgroundColor: bg,
                  opacity: isSubmitted ? 0.45 : pressed ? 0.8 : 1,
                  transform: pressed && !isSubmitted ? [{ scale: 0.97 }] : undefined,
                },
              ]}
            >
              <Text style={[styles.actionBtnText, { color: fg, fontSize: p.fontSm }]}>{act.label}</Text>
            </Pressable>
          );
        })}
      </View>
    );
  }

  return (
    <View style={styles.wrapRow}>
      <Pressable
        disabled={isSubmitted}
        onPress={() => onAction("allow")}
        style={({ pressed }: PressState) => [
          styles.actionBtn,
          {
            borderColor: p.accent,
            backgroundColor: p.accent,
            opacity: isSubmitted ? 0.45 : pressed ? 0.8 : 1,
            transform: pressed && !isSubmitted ? [{ scale: 0.97 }] : undefined,
          },
        ]}
      >
        <Icon name="Check" size={12} color={p.accentFg} />
        <Text style={{ color: p.accentFg, fontSize: p.fontSm, fontWeight: "600" }}>允许</Text>
      </Pressable>
      <Pressable
        disabled={isSubmitted}
        onPress={() => onAction("deny")}
        style={({ pressed }: PressState) => [
          styles.actionBtn,
          {
            borderColor: p.dangerBorder,
            backgroundColor: p.dangerSoft,
            opacity: isSubmitted ? 0.45 : pressed ? 0.8 : 1,
            transform: pressed && !isSubmitted ? [{ scale: 0.97 }] : undefined,
          },
        ]}
      >
        <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>拒绝</Text>
      </Pressable>
    </View>
  );
}

function InPlaceQuestionForm({
  questions,
  disabled,
  palette: p,
  onSubmitAnswers,
  onDismiss,
}: {
  questions: readonly QuestionFormItem[];
  disabled: boolean;
  palette: CockpitPalette;
  onSubmitAnswers: (answers: Record<string, string>) => void;
  onDismiss: (answersOnOptionalSkip: Record<string, string> | null) => void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedByIdx, setSelectedByIdx] = useState<Record<number, ReadonlySet<number>>>({});
  const [customTextByIdx, setCustomTextByIdx] = useState<Record<number, string>>({});

  const safeIndex = Math.min(activeIndex, Math.max(0, questions.length - 1));
  const current = questions[safeIndex];
  if (!current) return null;

  const currentSelected = selectedByIdx[safeIndex] ?? new Set<number>();
  const currentCustom = customTextByIdx[safeIndex] ?? "";
  const showInput = questionShowsTextInput(current);
  const currentAnswered = isQuestionAnswered(current, safeIndex, selectedByIdx, customTextByIdx);
  const allAnswered = areQuestionsAnswered(questions, selectedByIdx, customTextByIdx);
  const isLast = safeIndex === questions.length - 1;
  const submitsOnDismiss = shouldSubmitEmptyOnDismiss(questions);
  const dismissLabel =
    questions.find((q) => q.dismissLabel)?.dismissLabel ?? (submitsOnDismiss ? "跳过" : "拒绝");
  const primaryDisabled = disabled || (isLast ? !allAnswered : !currentAnswered);

  const toggleOption = (optIndex: number) => {
    const next = new Set(currentSelected);
    if (current.multiSelect) {
      if (next.has(optIndex)) next.delete(optIndex);
      else next.add(optIndex);
    } else if (next.has(optIndex)) {
      next.clear();
    } else {
      next.clear();
      next.add(optIndex);
    }
    setSelectedByIdx((prev) => ({ ...prev, [safeIndex]: next }));
    if (!current.multiSelect && currentCustom) {
      setCustomTextByIdx((prev) => {
        const copy = { ...prev };
        delete copy[safeIndex];
        return copy;
      });
    }
  };

  const handleCustomTextChange = (text: string) => {
    setCustomTextByIdx((prev) => ({ ...prev, [safeIndex]: text }));
    if (!current.multiSelect && text.length > 0 && currentSelected.size > 0) {
      setSelectedByIdx((prev) => ({ ...prev, [safeIndex]: new Set<number>() }));
    }
  };

  const handlePrimary = () => {
    if (primaryDisabled) return;
    if (isLast) {
      onSubmitAnswers(buildQuestionFormAnswers(questions, selectedByIdx, customTextByIdx));
    } else {
      setActiveIndex((idx) => Math.min(idx + 1, questions.length - 1));
    }
  };

  return (
    <View style={{ gap: 7 }} testID="cockpit-inline-question-form">
      {questions.length > 1 ? (
        <View style={styles.wrapRow}>
          {questions.map((q, idx) => {
            const active = idx === safeIndex;
            const answered = isQuestionAnswered(q, idx, selectedByIdx, customTextByIdx);
            return (
              <CockpitChip
                key={`${idx}:${q.header}`}
                label={`${answered ? "✓ " : ""}${q.header}`}
                active={active}
                disabled={disabled}
                fgColor={active ? p.accent : answered ? p.success : p.fgMuted}
                bgColor={active ? p.accentSoft : answered ? p.successSoft : p.surface1}
                borderColor={active ? p.accentBorder : answered ? p.successBorder : p.hairline}
                palette={p}
                onPress={() => setActiveIndex(idx)}
              />
            );
          })}
          <Text
            style={{
              color: p.fgSubtle,
              fontSize: p.fontXs,
              fontVariant: [...TABULAR_NUMS],
              marginLeft: "auto",
            }}
          >
            {safeIndex + 1}/{questions.length}
          </Text>
        </View>
      ) : null}

      <Text style={{ color: p.fg, fontSize: p.fontSm, lineHeight: 18, fontWeight: "500" }}>
        {current.question}
      </Text>

      {current.options.length > 0 ? (
        <View style={{ gap: 5 }}>
          {current.options.map((opt, optIdx) => {
            const checked = currentSelected.has(optIdx);
            let optIcon = "Circle";
            if (current.multiSelect) {
              optIcon = checked ? "CheckSquare" : "Square";
            } else if (checked) {
              optIcon = "CheckCircle2";
            }

            return (
              <Pressable
                key={`${optIdx}:${opt.label}`}
                disabled={disabled}
                onPress={() => toggleOption(optIdx)}
                style={({ pressed, hovered }: PressState) => [
                  styles.questionOption,
                  {
                    borderColor: checked ? p.accentBorder : p.hairline,
                    backgroundColor: checked
                      ? p.accentSoft
                      : hovered
                        ? p.surfaceHover
                        : p.surface1,
                    opacity: disabled ? 0.5 : pressed ? 0.82 : 1,
                  },
                ]}
              >
                <View style={{ paddingTop: 1 }}>
                  <Icon name={optIcon} size={13} color={checked ? p.accent : p.fgMuted} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text
                    style={{
                      color: p.fg,
                      fontSize: p.fontSm,
                      fontWeight: checked ? "600" : "500",
                    }}
                  >
                    {opt.label}
                  </Text>
                  {opt.description ? (
                    <Text style={{ color: p.fgMuted, fontSize: p.fontXs, lineHeight: 16 }}>
                      {opt.description}
                    </Text>
                  ) : null}
                  {opt.preview ? (
                    <Text
                      style={{
                        color: p.fgMuted,
                        fontSize: p.fontCode,
                        fontFamily: p.monoFont,
                        backgroundColor: p.surface0,
                        padding: 6,
                        borderRadius: 5,
                      }}
                    >
                      {opt.preview}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {showInput ? (
        <TextInput
          value={currentCustom}
          onChangeText={handleCustomTextChange}
          editable={!disabled}
          placeholder={
            current.placeholder ??
            (current.options.length === 0 ? "输入你的回答…" : "或输入自定义回答…")
          }
          placeholderTextColor={p.fgSubtle}
          style={[
            styles.customInput,
            {
              borderColor: currentCustom.trim() ? p.accentBorder : p.hairline,
              backgroundColor: p.surface1,
              color: p.fg,
              fontSize: p.fontSm,
            },
          ]}
        />
      ) : null}

      <View style={styles.wrapRow}>
        <Pressable
          disabled={primaryDisabled}
          onPress={handlePrimary}
          style={({ pressed }: PressState) => [
            styles.actionBtn,
            {
              borderColor: p.accent,
              backgroundColor: p.accent,
              opacity: primaryDisabled ? 0.42 : pressed ? 0.8 : 1,
              transform: pressed && !primaryDisabled ? [{ scale: 0.97 }] : undefined,
            },
          ]}
        >
          <Icon name="Check" size={12} color={p.accentFg} />
          <Text style={{ color: p.accentFg, fontSize: p.fontSm, fontWeight: "600" }}>
            {isLast ? "提交回答" : "下一题"}
          </Text>
        </Pressable>
        <Pressable
          disabled={disabled}
          onPress={() =>
            onDismiss(
              submitsOnDismiss
                ? buildQuestionFormAnswers(questions, selectedByIdx, customTextByIdx)
                : null,
            )
          }
          style={({ pressed }: PressState) => [
            styles.actionBtn,
            {
              borderColor: p.hairline,
              backgroundColor: p.surface1,
              opacity: disabled ? 0.42 : pressed ? 0.8 : 1,
            },
          ]}
        >
          <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>{dismissLabel}</Text>
        </Pressable>
      </View>
    </View>
  );
}
