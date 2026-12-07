import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type {
  PluginTimelineItemProps,
  PluginTimelineRendererContribution,
  PluginTimelineTransformerContribution,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { TimelineMode } from "../shared/settings";
import {
  STEPS_TIMELINE_KIND,
  extractStepsFromToolCall,
  formatStepsSummaryLine,
  stepsTimelineDataSchema,
  summarizeSteps,
  type StepsTimelineData,
} from "../shared/steps";
import { StepList } from "./step-list";

export function createStepsTimelineTransformer(
  getMode: () => TimelineMode,
): PluginTimelineTransformerContribution<"tool_call"> {
  return {
    id: "agy-steps-update",
    query: { itemType: "tool_call" },
    transform({ item }) {
      const mode = getMode();
      if (mode === "raw") return undefined;

      const extracted = extractStepsFromToolCall(item);
      if (!extracted) return undefined;

      if (mode === "hide") {
        return { items: [] };
      }

      const data: StepsTimelineData = {
        callId: extracted.callId,
        toolStatus: extracted.toolStatus,
        steps: extracted.steps,
      };
      return {
        items: [
          {
            type: "plugin",
            kind: STEPS_TIMELINE_KIND,
            version: 1,
            data,
          },
        ],
      };
    },
  };
}

export function StepsTimelineCard({
  item,
  theme,
  layout,
}: PluginTimelineItemProps<StepsTimelineData>) {
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const { colors } = theme;
  const { steps } = item.data;
  const summary = summarizeSteps(steps);
  const summaryLine = formatStepsSummaryLine(steps);
  const active = hovered || expanded;

  const leadingIcon = expanded
    ? "ChevronDown"
    : hovered
      ? "ChevronRight"
      : summary.hasFailure
        ? "TriangleAlert"
        : summary.isAllFinished
          ? "SquareCheck"
          : "ListTodo";

  const iconColor = summary.hasFailure
    ? colors.statusDanger
    : summary.isAllFinished && !expanded && !hovered
      ? colors.statusSuccess
      : active
        ? colors.foreground
        : colors.foregroundMuted;

  // Match Paseo's native tool-call-badge box model (marginHorizontal: -13, 8px radius card, 12px icon in 22x22 slot).
  return (
    <View testID="agy-steps-timeline-card" style={{ marginHorizontal: -13, minWidth: 0 }}>
      <View
        style={{
          borderRadius: 8,
          borderWidth: 1,
          borderColor: expanded ? colors.border : "transparent",
          backgroundColor: active ? colors.surface1 : "transparent",
          overflow: "hidden",
          minWidth: 0,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`步骤清单：${summaryLine}`}
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((value) => !value)}
          onHoverIn={() => setHovered(true)}
          onHoverOut={() => {
            setHovered(false);
            setPressed(false);
          }}
          onPressIn={() => setPressed(true)}
          onPressOut={() => setPressed(false)}
          style={{
            paddingHorizontal: 8,
            paddingVertical: 4,
            minHeight: layout.platform === "web" ? 30 : 44,
            flexDirection: "row",
            alignItems: "center",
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
            <Icon name={leadingIcon} size={12} color={iconColor} />
          </View>
          <Text
            style={{
              color: active ? colors.foreground : colors.foregroundMuted,
              fontSize: 13.5,
              lineHeight: 18,
              flexShrink: 0,
            }}
          >
            步骤清单
          </Text>
          <Text
            numberOfLines={1}
            style={{
              color: summary.hasFailure ? colors.statusDanger : colors.foregroundMuted,
              fontSize: 12,
              lineHeight: 18,
              marginLeft: 8,
              flexShrink: 1,
              minWidth: 0,
            }}
          >
            {summaryLine}
          </Text>
        </Pressable>
        {expanded ? (
          <View
            testID="agy-steps-timeline-details"
            style={{
              borderTopWidth: 1,
              borderTopColor: colors.border,
              paddingHorizontal: layout.compact ? 8 : 10,
              paddingVertical: 8,
              minWidth: 0,
            }}
          >
            {steps.length > 0 ? (
              <StepList steps={steps} theme={theme} dense />
            ) : (
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                本次调用已清空任务步骤清单。
              </Text>
            )}
          </View>
        ) : null}
      </View>
    </View>
  );
}

export const stepsTimelineRenderer = {
  kind: STEPS_TIMELINE_KIND,
  version: 1,
  schema: stepsTimelineDataSchema,
  Component: StepsTimelineCard,
} satisfies PluginTimelineRendererContribution<typeof stepsTimelineDataSchema>;
