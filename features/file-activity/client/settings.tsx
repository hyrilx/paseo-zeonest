import { useState } from "react";
import { Text, View } from "react-native";
import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { SettingsActionBar, SettingsStateGate, useDraftSettings } from "../../../kit/client";
import { preferences, preferencesSchema } from "../shared/settings";

const modeOptions = [
  { label: "跟随最新轮", value: "latest" },
  { label: "手动选轮", value: "manual" },
  { label: "全会话", value: "all" },
] as const;

const sortOptions = [
  { label: "时间", value: "time" },
  { label: "类别", value: "kind" },
  { label: "路径", value: "path" },
] as const;

const maxEntriesOptions = [
  { label: "1000 条", value: "1000" },
  { label: "5000 条", value: "5000" },
  { label: "20000 条", value: "20000" },
] as const;

const previewLinesOptions = [
  { label: "100 行", value: "100" },
  { label: "300 行", value: "300" },
  { label: "1000 行", value: "1000" },
] as const;

export function FileActivitySettings({ theme, layout }: PluginSurfaceProps) {
  const controller = useDraftSettings(preferences, {
    savedMessage: "已保存。重新打开面板可应用配置。",
  });
  const [showDetails, setShowDetails] = useState(false);
  const disabled = controller.busy || controller.stale;

  const columnStyle = layout.compact ? undefined : { flex: 1 };

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
        新面板使用以下默认值，已有面板保留各会话的显示设置。历史与正文限制在重新打开后生效。
      </Text>

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取文件活动配置…"
        errorLabel="无法读取文件活动配置"
        invalidResetLabel="恢复默认配置"
      >
        {(draft) => (
          <View style={{ flexDirection: layout.compact ? "column" : "row", gap: layout.compact ? 14 : 12, alignItems: "stretch" }}>
            <View style={columnStyle}>
              <SettingsSection title="默认显示">
                <SettingsCard>
                  <SettingsSelect
                    label="查看范围"
                    value={draft.defaultMode}
                    disabled={disabled}
                    options={modeOptions}
                    onValueChange={(defaultMode) => controller.patchDraft({ defaultMode })}
                  />
                  <SettingsSelect
                    label="排序"
                    value={draft.defaultSort}
                    disabled={disabled}
                    options={sortOptions}
                    onValueChange={(defaultSort) => controller.patchDraft({ defaultSort })}
                  />
                  <SettingsSwitch
                    label="降序"
                    value={draft.descending}
                    disabled={disabled}
                    onValueChange={(descending) => controller.patchDraft({ descending })}
                  />
                  <SettingsSwitch
                    label="包含未完成请求"
                    value={draft.includeUnsuccessful}
                    disabled={disabled}
                    onValueChange={(includeUnsuccessful) => controller.patchDraft({ includeUnsuccessful })}
                  />
                </SettingsCard>
              </SettingsSection>
            </View>
            <View style={columnStyle}>
              <SettingsSection title="历史与正文">
                <SettingsCard>
                  <SettingsSelect
                    label="历史记录上限"
                    hint="计入所有时间线条目，超出时保留最近记录。"
                    value={String(draft.maxEntries)}
                    disabled={disabled}
                    options={maxEntriesOptions}
                    onValueChange={(value) => {
                      const parsed = preferencesSchema.shape.maxEntries.safeParse(Number(value));
                      if (parsed.success) controller.patchDraft({ maxEntries: parsed.data });
                    }}
                  />
                  <SettingsSelect
                    label="每次展开的正文行数"
                    hint="长正文可继续分批展开。"
                    value={String(draft.previewLines)}
                    disabled={disabled}
                    options={previewLinesOptions}
                    onValueChange={(value) => {
                      const parsed = preferencesSchema.shape.previewLines.safeParse(Number(value));
                      if (parsed.success) controller.patchDraft({ previewLines: parsed.data });
                    }}
                  />
                </SettingsCard>
              </SettingsSection>
            </View>
          </View>
        )}
      </SettingsStateGate>

      <SettingsActionBar
        controller={controller}
        theme={theme}
        layout={layout}
        hint="保存后，重新打开面板可应用新配置。"
      />

      <SettingsCard>
        <SettingsAction
          label="打开方式与记录范围"
          actionLabel={showDetails ? "收起" : "查看"}
          onPress={() => setShowDetails((value) => !value)}
        />
        {showDetails ? (
          <>
            <SettingsRow
              label="工作区侧边栏「+」→ 文件活动"
              hint="当前会话的 Command Center 可执行「查看当前会话文件活动」。功能默认关闭，启用后需整体重载 Zeonest。"
            />
            <SettingsRow
              label="仅分析所选会话的工具记录"
              hint="不读取磁盘、不保存聊天正文。未识别的 shell 命令不计入；写入未区分新增或覆盖时按修改记录。未完成包括进行中、失败和取消的请求。"
            />
            <SettingsRow
              label="最新轮跟随新消息"
              hint="SDK 0.19.0 仍未提供随对话滚动联动或反向定位消息的接口。"
            />
          </>
        ) : null}
      </SettingsCard>
    </View>
  );
}

export default {
  id: "file-activity-settings",
  title: "文件活动",
  icon: "Files",
  Component: FileActivitySettings,
} satisfies PluginSettingsScreenContribution;
