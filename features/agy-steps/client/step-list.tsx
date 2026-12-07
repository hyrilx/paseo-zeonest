import { Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { stepStatusLabel, type StepItem, type StepStatus } from "../shared/steps";

interface StepVisual {
  icon: "SquareCheck" | "LoaderCircle" | "Square" | "ArrowRight" | "OctagonX";
  iconColor: string;
  titleColor: string;
  strike: boolean;
  bold: boolean;
  highlight: boolean;
  badgeText: string | null;
  badgeColor: string;
}

function getStepVisual(status: StepStatus, colors: PluginTheme["colors"]): StepVisual {
  switch (status) {
    case "done":
      return {
        icon: "SquareCheck",
        iconColor: colors.statusSuccess,
        titleColor: colors.foregroundMuted,
        strike: true,
        bold: false,
        highlight: false,
        badgeText: null,
        badgeColor: colors.foregroundMuted,
      };
    case "in_progress":
      return {
        icon: "LoaderCircle",
        iconColor: colors.accent,
        titleColor: colors.foreground,
        strike: false,
        bold: true,
        highlight: true,
        badgeText: "进行中",
        badgeColor: colors.accent,
      };
    case "pending":
      return {
        icon: "Square",
        iconColor: colors.foregroundMuted,
        titleColor: colors.foreground,
        strike: false,
        bold: false,
        highlight: false,
        badgeText: null,
        badgeColor: colors.foregroundMuted,
      };
    case "skipped":
      return {
        icon: "ArrowRight",
        iconColor: colors.foregroundMuted,
        titleColor: colors.foregroundMuted,
        strike: true,
        bold: false,
        highlight: false,
        badgeText: "已跳过",
        badgeColor: colors.foregroundMuted,
      };
    case "failed":
      return {
        icon: "OctagonX",
        iconColor: colors.statusDanger,
        titleColor: colors.statusDanger,
        strike: false,
        bold: true,
        highlight: false,
        badgeText: "失败",
        badgeColor: colors.statusDanger,
      };
  }
}

export function StepList({
  steps,
  theme,
  dense = false,
}: {
  steps: readonly StepItem[];
  theme: PluginTheme;
  dense?: boolean;
}) {
  const { colors } = theme;
  const fontSize = dense ? 13 : 14;
  const lineHeight = dense ? 19 : 20;

  return (
    <View testID="agy-steps-list" style={{ gap: dense ? 4 : 6, minWidth: 0 }}>
      {steps.map((step, index) => {
        const visual = getStepVisual(step.status, colors);
        const statusText = stepStatusLabel(step.status);
        return (
          <View
            key={`${index}-${step.title}`}
            testID={`agy-step-row-${index}`}
            accessibilityLabel={`第 ${index + 1} 步，${statusText}：${step.title}`}
            style={{
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 8,
              minWidth: 0,
              paddingHorizontal: 8,
              paddingVertical: dense ? 5 : 7,
              borderRadius: 8,
              backgroundColor: visual.highlight ? colors.surface1 : undefined,
              borderWidth: visual.highlight ? 1 : 0,
              borderColor: visual.highlight ? colors.border : undefined,
            }}
          >
            <View
              style={{
                width: 18,
                height: lineHeight,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Icon name={visual.icon} size={dense ? 14 : 15} color={visual.iconColor} />
            </View>
            <Text
              selectable
              style={{
                flex: 1,
                minWidth: 0,
                color: visual.titleColor,
                fontSize,
                lineHeight,
                fontWeight: visual.bold ? "600" : "400",
                textDecorationLine: visual.strike ? "line-through" : "none",
              }}
            >
              {step.title}
            </Text>
            {visual.badgeText ? (
              <Text
                style={{
                  color: visual.badgeColor,
                  fontSize: 11,
                  lineHeight,
                  fontWeight: "600",
                  flexShrink: 0,
                }}
              >
                {visual.badgeText}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
