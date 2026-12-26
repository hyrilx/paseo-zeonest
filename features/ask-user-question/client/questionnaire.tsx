import { useRpc, useSettings, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { normalizeAntigravityQuestions } from "../shared/antigravity";
import {
  recoverAntigravityQuestionnaire,
  recoverQuestionnaire,
  type AntigravityLookup,
  type TimelineData,
} from "../shared/contracts";
import { preferences } from "../shared/settings";
import { answerText, selectedLabels, type Question, type Questionnaire } from "./transform";

type Props = PluginTimelineItemProps<TimelineData>;

export function QuestionnaireRenderer(props: Props) {
  const { data } = props.item;
  if ("summary" in data) return <RecoveredQuestionnaire {...props} lookup={data} />;
  if ("antigravityQuestions" in data) return <RecoveredAntigravityQuestionnaire {...props} lookup={data} />;
  return <QuestionnaireCard {...props} data={data} />;
}

function RecoveredQuestionnaire(props: Props & { lookup: { callId: string; summary: string } }) {
  const recover = useRpc(recoverQuestionnaire);
  const [requested, setRequested] = useState(false);
  const query = useQuery({
    queryKey: ["zeonest", "ask-user-question", props.host.id, props.agentId, props.lookup.callId, props.lookup.summary],
    queryFn: async () => {
      const data = await recover({ agentId: props.agentId, ...props.lookup });
      if (!data) throw new Error("原始选项暂不可用");
      return data;
    },
    enabled: requested, staleTime: Infinity, gcTime: 60_000, retry: 1, refetchOnWindowFocus: false,
  });
  return (
    <QuestionnaireCard
      {...props}
      data={query.data ?? undefined}
      fallback={props.lookup.summary}
      onExpand={() => setRequested(true)}
      retry={query.isError ? () => { void query.refetch(); } : undefined}
      retryLabel="重试读取选项"
      notice={query.isPending ? "正在读取原始选项…" : "原始选项不可用，以下保留原始问答。"}
    />
  );
}

function RecoveredAntigravityQuestionnaire(props: Props & { lookup: AntigravityLookup }) {
  const recover = useRpc(recoverAntigravityQuestionnaire);
  const settings = useSettings(preferences);
  const [expanded, setExpanded] = useState(false);
  const settingsKey = settings.status === "ready"
    ? `ready:${settings.revision}:${settings.values.antigravityDataDir}`
    : settings.status === "loading"
      ? null
      : settings.status;
  const previewQuestions = useMemo(
    () => normalizeAntigravityQuestions(props.lookup.antigravityQuestions),
    [props.lookup.antigravityQuestions],
  );
  const fingerprint = useMemo(
    () => JSON.stringify(props.lookup.antigravityQuestions),
    [props.lookup.antigravityQuestions],
  );
  const query = useQuery({
    queryKey: [
      "zeonest",
      "ask-user-question",
      "antigravity",
      props.host.id,
      props.agentId,
      props.lookup.callId,
      fingerprint,
      settingsKey ?? "loading",
    ],
    queryFn: async () => {
      const data = await recover({ agentId: props.agentId, ...props.lookup });
      if (!data) throw new Error("答案记录暂不可用");
      return data;
    },
    enabled: settingsKey !== null && expanded,
    staleTime: Infinity,
    gcTime: 60_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });
  const waitingSettings = settingsKey === null;
  return (
    <QuestionnaireCard
      {...props}
      data={waitingSettings ? undefined : (query.data ?? undefined)}
      previewQuestions={previewQuestions}
      onExpandedChange={setExpanded}
      retry={!waitingSettings && query.isError ? () => { void query.refetch(); } : undefined}
      retryLabel="重试读取答案"
      notice={waitingSettings || query.isPending ? "正在读取答案…" : "答案记录暂不可用，以下保留原始题目与候选选项。"}
    />
  );
}

function QuestionnaireCard({
  data,
  previewQuestions,
  fallback,
  notice,
  onExpand,
  onExpandedChange,
  retry,
  retryLabel = "重试读取选项",
  theme: { colors },
  layout,
}: Props & {
  data?: Questionnaire;
  previewQuestions?: readonly Question[];
  fallback?: string;
  notice?: string;
  onExpand?: () => void;
  onExpandedChange?: (expanded: boolean) => void;
  retry?: () => void;
  retryLabel?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [previews, setPreviews] = useState<Record<string, boolean>>({});
  const questions = data?.questions ?? previewQuestions ?? [];
  const result = data?.result;
  const allSkipped = !!result
    && questions.length > 0
    && result.answers.length === 0
    && (result.skipped?.length ?? 0) === questions.length;
  const status = !result ? "选项回顾" : result.error ? "出错" : result.cancelled ? "已取消"
    : allSkipped ? "已跳过"
      : result.answers.length < questions.length ? "部分回答" : "已回答";
  const active = hovered || expanded;
  const iconColor = result?.error
    ? colors.statusDanger
    : active
      ? colors.foreground
      : colors.foregroundMuted;
  const textStyle = { color: colors.foreground, fontSize: 14, lineHeight: 21 };
  const mutedStyle = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 };

  // Match Paseo's native tool-call-badge box model (marginHorizontal: -13, 8px radius card, 12px icon in 22x22 slot).
  return (
    <View testID="questionnaire" style={{ marginHorizontal: -13, minWidth: 0 }}>
      <View
        testID="questionnaire-card"
        style={{
          borderRadius: 8,
          borderWidth: 1,
          borderColor: expanded ? colors.border : "transparent",
          overflow: "hidden",
          minWidth: 0,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="问答选项回顾"
          accessibilityState={{ expanded }}
          onPress={() => {
            const next = !expanded;
            if (next) onExpand?.();
            onExpandedChange?.(next);
            setExpanded(next);
          }}
          onHoverIn={() => setHovered(true)}
          onHoverOut={() => { setHovered(false); setPressed(false); }}
          onPressIn={() => setPressed(true)}
          onPressOut={() => setPressed(false)}
          style={{
            paddingHorizontal: 8,
            paddingVertical: 4,
            minHeight: layout.platform === "web" ? 30 : 44,
            flexDirection: "row",
            alignItems: "center",
            backgroundColor: active ? colors.surface1 : "transparent",
            opacity: pressed ? 0.9 : 1,
          }}
        >
          <View
            style={{
              width: 22,
              height: 22,
              marginRight: 4,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Icon
              name={expanded ? "ChevronDown" : hovered ? "ChevronRight" : "MessageCircleQuestion"}
              size={12}
              color={iconColor}
            />
          </View>
          <Text
            style={{
              color: active ? colors.foreground : colors.foregroundMuted,
              fontSize: 13.5,
              lineHeight: 18,
              flexShrink: 0,
            }}
          >
            问答
          </Text>
          <Text
            numberOfLines={1}
            style={{
              color: result?.error ? colors.statusDanger : colors.foregroundMuted,
              fontSize: 12,
              lineHeight: 18,
              marginLeft: 8,
              flexShrink: 1,
              minWidth: 0,
            }}
          >
            {questions.length > 0 ? `${questions.length} 个问题 · ${status}` : status}
          </Text>
        </Pressable>
        {expanded ? (
          <View
            testID="questionnaire-details"
            style={{
              borderTopWidth: 1,
              borderTopColor: colors.border,
              paddingHorizontal: layout.compact ? 10 : 12,
              paddingVertical: 10,
              gap: 14,
              minWidth: 0,
            }}
          >
            {!data ? (
              <View style={{ gap: 6, minWidth: 0 }}>
                <Text style={mutedStyle}>{notice}</Text>
                {fallback ? <Text selectable style={textStyle}>{fallback}</Text> : null}
                {retry ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={retryLabel}
                    onPress={retry}
                    style={{
                      alignSelf: "flex-start",
                      justifyContent: "center",
                      minHeight: layout.platform === "web" ? undefined : 44,
                    }}
                  >
                    <Text style={{ ...mutedStyle, color: colors.accent }}>{retryLabel}</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {questions.map((question, index) => {
              const answer = result?.answers.find((entry) => entry.questionIndex === index);
              const skipped = result?.skipped?.includes(index) ?? false;
              const selected = selectedLabels(answer);
              const showDivider = index > 0 || !data;
              return (
                <View
                  key={index}
                  testID={`question-${index}`}
                  style={{
                    gap: 8,
                    minWidth: 0,
                    borderTopWidth: showDivider ? 1 : 0,
                    borderTopColor: colors.border,
                    paddingTop: showDivider ? 14 : 0,
                  }}
                >
                  <Text style={mutedStyle}>
                    {question.header ? `${question.header} · ` : ""}{!question.options.length ? "自由回答" : question.multiSelect ? "多选" : "单选"}
                  </Text>
                  <Text selectable style={{ ...textStyle, fontWeight: "500" }}>Q{index + 1}. {question.question}</Text>
                  {question.context ? <Text selectable style={mutedStyle}>{question.context}</Text> : null}
                  {question.options.length ? (
                    <View style={{ gap: 10, paddingVertical: 4 }}>
                      {question.options.map((option, optionIndex) => {
                        const chosen = selected.includes(option.label);
                        const key = `${index}-${optionIndex}`;
                        return (
                          <View
                            key={optionIndex}
                            testID={`option-${key}`}
                            style={{ flexDirection: "row", gap: 8, minWidth: 0 }}
                          >
                            <View style={{ width: 18, minHeight: 21, alignItems: "center", justifyContent: "flex-start", paddingTop: 3, flexShrink: 0 }}>
                              {chosen ? <Icon name="Check" size={14} color={colors.accent} />
                                : <Text style={mutedStyle}>{optionIndex + 1}.</Text>}
                            </View>
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                              <Text
                                selectable
                                style={{
                                  ...textStyle,
                                  color: chosen ? colors.accent : colors.foreground,
                                  fontWeight: chosen ? "500" : "normal",
                                }}
                              >
                                {option.label}{option.recommended ? "（推荐）" : ""}{chosen ? "（已选）" : ""}
                              </Text>
                              {option.description ? <Text selectable style={mutedStyle}>{option.description}</Text> : null}
                              {option.preview !== undefined ? (
                                <>
                                  <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={`问题 ${index + 1} 选项 ${optionIndex + 1} 预览`}
                                    accessibilityState={{ expanded: !!previews[key] }}
                                    onPress={() => setPreviews((current) => ({ ...current, [key]: !current[key] }))}
                                    style={{
                                      alignSelf: "flex-start",
                                      paddingVertical: layout.platform === "web" ? 4 : 8,
                                      minHeight: layout.platform === "web" ? undefined : 44,
                                      flexDirection: "row",
                                      alignItems: "center",
                                      gap: 4,
                                    }}
                                  >
                                    <Icon name={previews[key] ? "ChevronDown" : "ChevronRight"} size={12} color={colors.foregroundMuted} />
                                    <Text style={mutedStyle}>{previews[key] ? "收起预览" : "查看预览"}</Text>
                                  </Pressable>
                                  {previews[key] ? (
                                    <Text
                                      selectable
                                      style={{
                                        ...textStyle,
                                        padding: 8,
                                        borderRadius: 6,
                                        backgroundColor: colors.surface1,
                                      }}
                                    >
                                      {option.preview}
                                    </Text>
                                  ) : null}
                                </>
                              ) : null}
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}
                  {result ? (
                    <Text selectable style={{ ...textStyle, fontWeight: "500" }}>
                      A{index + 1}. {answer ? `${answer.kind === "custom" ? "自定义：" : ""}${answerText(answer)}` : skipped ? "已跳过" : "未回答"}
                    </Text>
                  ) : null}
                  {answer?.notes ? <Text selectable style={textStyle}>补充：{answer.notes}</Text> : null}
                </View>
              );
            })}
            {result?.globalNote ? <Text selectable style={textStyle}>整体补充：{result.globalNote}</Text> : null}
            {result?.error ? <Text selectable style={{ ...textStyle, color: colors.statusDanger }}>问答错误：{result.error}</Text> : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}
