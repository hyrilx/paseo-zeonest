import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsSelect, TextInput } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import type { FormulaEvalContext } from "../../shared/formula";
import { COMMON_TIMEZONES, computeResetAt, WEEKDAY_OPTIONS } from "../../shared/reset";
import type { ResetMode, ResetRule } from "../../shared/schema";

const RESET_MODE_OPTIONS: readonly { value: ResetMode; label: string }[] = [
  { value: "none", label: "不自动重置" },
  { value: "daily", label: "每日固定时刻" },
  { value: "weekly", label: "每周固定星期" },
  { value: "monthly", label: "每月固定日期" },
  { value: "rolling", label: "固定滚动窗口（如 5 小时）" },
  { value: "field_iso", label: "响应字段：ISO 时间字符串" },
  { value: "field_unix_s", label: "响应字段：Unix 秒时间戳" },
  { value: "field_unix_ms", label: "响应字段：Unix 毫秒时间戳" },
  { value: "field_relative_s", label: "响应字段：距离重置剩余秒数" },
  { value: "formula", label: "自定义公式（输出时间戳或 ISO）" },
];

export interface ResetRuleEditorProps {
  rule: ResetRule;
  onChange(next: ResetRule): void;
  previewCtx: FormulaEvalContext | null;
  onFocusFormula?: () => void;
  theme: PluginTheme;
  compact: boolean;
}

export function ResetRuleEditor({
  rule,
  onChange,
  previewCtx,
  onFocusFormula,
  theme,
  compact,
}: ResetRuleEditorProps) {
  const preview = useMemo(() => {
    if (rule.mode === "none") return null;
    const computed = computeResetAt(rule, previewCtx ?? { res: {} });
    if (computed.error) return { ok: false, text: computed.error };
    if (!computed.resetsAt) return { ok: false, text: "当前响应未算出有效重置时间" };
    const formatted = new Date(computed.resetsAt).toLocaleString(undefined, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    return { ok: true, text: `预计下次重置：${formatted}` };
  }, [rule, previewCtx]);

  const inputStyle = {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface0,
  };

  const needsFormula =
    rule.mode === "field_iso" ||
    rule.mode === "field_unix_s" ||
    rule.mode === "field_unix_ms" ||
    rule.mode === "field_relative_s" ||
    rule.mode === "formula";

  const needsClock = rule.mode === "daily" || rule.mode === "weekly" || rule.mode === "monthly";

  return (
    <View
      style={{
        gap: 10,
        padding: 10,
        borderRadius: 8,
        backgroundColor: theme.colors.surface0,
        borderWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      <SettingsSelect<ResetMode>
        label="重置算法"
        hint="用于计算 Paseo 用量卡片中的倒计时与预计耗尽预测。"
        value={rule.mode}
        options={RESET_MODE_OPTIONS}
        onValueChange={(mode) => onChange({ ...rule, mode })}
      />

      {needsFormula ? (
        <View style={{ gap: 4 }}>
          <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foreground }}>
            重置时间字段 / 公式
          </Text>
          <TextInput
            value={rule.formula}
            onFocus={onFocusFormula}
            onChangeText={(formula) => onChange({ ...rule, formula })}
            placeholder={
              rule.mode === "field_iso"
                ? "例如：data.reset_at"
                : rule.mode === "field_unix_s"
                  ? "例如：data.expires_at"
                  : rule.mode === "field_relative_s"
                    ? '例如：headers["x-ratelimit-reset"]'
                    : "例如：data.next_reset_ts"
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            style={inputStyle}
          />
        </View>
      ) : null}

      {needsClock ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foreground }}>
                重置时刻（HH:mm）
              </Text>
              <TextInput
                value={rule.time}
                onChangeText={(time) => onChange({ ...rule, time })}
                placeholder="00:00"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={inputStyle}
              />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foreground }}>
                时区（支持 UTC / local / IANA / UTC+8）
              </Text>
              <TextInput
                value={rule.timezone}
                onChangeText={(timezone) => onChange({ ...rule, timezone })}
                placeholder="UTC 或 Asia/Shanghai"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={inputStyle}
              />
            </View>
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {COMMON_TIMEZONES.slice(0, 5).map((tz) => {
              const active = rule.timezone === tz.value;
              return (
                <Pressable
                  key={tz.value}
                  accessibilityRole="button"
                  onPress={() => onChange({ ...rule, timezone: tz.value })}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                    backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 11,
                      color: active ? theme.colors.accent : theme.colors.foregroundMuted,
                    }}
                  >
                    {tz.value}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {rule.mode === "weekly" ? (
            <View style={{ gap: 4 }}>
              <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foreground }}>
                每周重置日
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {WEEKDAY_OPTIONS.map((item) => {
                  const active = rule.weekday === item.value;
                  return (
                    <Pressable
                      key={item.value}
                      accessibilityRole="button"
                      onPress={() => onChange({ ...rule, weekday: item.value })}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: active ? theme.colors.accent : theme.colors.border,
                        backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          color: active ? theme.colors.accent : theme.colors.foreground,
                        }}
                      >
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {rule.mode === "monthly" ? (
            <View style={{ gap: 4 }}>
              <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foreground }}>
                每月几日重置（1–31，月末自动按当月最大天数夹逼）
              </Text>
              <TextInput
                value={String(rule.dayOfMonth)}
                onChangeText={(text) => {
                  const parsed = Number.parseInt(text, 10);
                  if (Number.isFinite(parsed)) {
                    onChange({ ...rule, dayOfMonth: Math.min(31, Math.max(1, parsed)) });
                  }
                }}
                keyboardType="numeric"
                placeholder="1"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={inputStyle}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {rule.mode === "rolling" ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foreground }}>
                周期长度（分钟）
              </Text>
              <TextInput
                value={String(rule.intervalMinutes)}
                onChangeText={(text) => {
                  const parsed = Number.parseInt(text, 10);
                  if (Number.isFinite(parsed) && parsed > 0) {
                    onChange({ ...rule, intervalMinutes: Math.min(525600, parsed) });
                  }
                }}
                keyboardType="numeric"
                placeholder="300"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={inputStyle}
              />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foreground }}>
                窗口起始时间公式（可选，留空按整周期对齐）
              </Text>
              <TextInput
                value={rule.formula}
                onFocus={onFocusFormula}
                onChangeText={(formula) => onChange({ ...rule, formula })}
                placeholder="例如：data.window_started_at"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={inputStyle}
              />
            </View>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {[
              { label: "1 小时", minutes: 60 },
              { label: "5 小时", minutes: 300 },
              { label: "24 小时", minutes: 1440 },
              { label: "7 天", minutes: 10080 },
            ].map((preset) => {
              const active = rule.intervalMinutes === preset.minutes;
              return (
                <Pressable
                  key={preset.minutes}
                  accessibilityRole="button"
                  onPress={() => onChange({ ...rule, intervalMinutes: preset.minutes })}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                    backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 11,
                      color: active ? theme.colors.accent : theme.colors.foregroundMuted,
                    }}
                  >
                    {preset.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {preview ? (
        <Text
          style={{
            fontSize: 11,
            color: preview.ok ? theme.colors.statusSuccess : theme.colors.statusWarning,
          }}
        >
          {preview.text}
        </Text>
      ) : null}
    </View>
  );
}
