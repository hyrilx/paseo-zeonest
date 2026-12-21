import { useState } from "react";
import { Text, View } from "react-native";
import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { SettingsActionBar, SettingsStateGate, useDraftSettings } from "../../../kit/client";
import { preferences, preferencesSchema } from "../shared/settings";

const modeOptions = [
  { label: "跟随最新轮", value: "latest" },
  { label: "手动选轮", value: "manual" },
  { label: "全会话", value: "all" },
] as const;

const viewOptions = [
  { label: "时间线", value: "timeline" },
  { label: "按文件汇总", value: "files" },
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
    savedMessage: "已保存。历史上限、正文行数与换行偏好会实时生效，默认筛选用于新打开的面板。",
  });
  const [showDetails, setShowDetails] = useState(false);
  const disabled = controller.busy || controller.stale;
  const columnStyle = layout.compact ? undefined : { flex: 1 };

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
        默认显示偏好用于新打开的面板，已有面板保留各会话的独立筛选状态。历史上限、正文展开行数与自动换行保存后即时生效。
      </Text>

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取文件活动配置…"
        errorLabel="无法读取文件活动配置"
        invalidResetLabel="恢复默认配置"
      >
        {(draft) => (
          <View
            style={{
              flexDirection: layout.compact ? "column" : "row",
              gap: layout.compact ? 14 : 12,
              alignItems: "stretch",
            }}
          >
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
                    label="默认视图"
                    hint="按时间线逐次展示，或按文件路径合并查看累计变更。"
                    value={draft.defaultView}
                    disabled={disabled}
                    options={viewOptions}
                    onValueChange={(defaultView) => controller.patchDraft({ defaultView })}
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
                    onValueChange={(includeUnsuccessful) =>
                      controller.patchDraft({ includeUnsuccessful })
                    }
                  />
                </SettingsCard>
              </SettingsSection>
            </View>
            <View style={columnStyle}>
              <SettingsSection title="历史与代码预览">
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
                    hint="长正文可分批继续展开，或一键展开全部。"
                    value={String(draft.previewLines)}
                    disabled={disabled}
                    options={previewLinesOptions}
                    onValueChange={(value) => {
                      const parsed = preferencesSchema.shape.previewLines.safeParse(Number(value));
                      if (parsed.success) controller.patchDraft({ previewLines: parsed.data });
                    }}
                  />
                  <SettingsSwitch
                    label="代码默认自动换行"
                    hint="窄侧边栏阅读长路径与长差异时无需频繁横向滚动。"
                    value={draft.wordWrap}
                    disabled={disabled}
                    onValueChange={(wordWrap) => controller.patchDraft({ wordWrap })}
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
        hint="保存后即时生效，默认显示偏好用于新建面板。"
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
              label="工作区侧边栏「+」→ 文件活动 / 命令中心 / /file-activity"
              hint="工作区面板默认自动跟随主区当前聚焦会话，也可手动锁定到指定会话；支持拖拽到主区宽屏查看大差异。在当前会话的 Command Center 可执行「查看当前会话文件活动」，或在对话框输入 /file-activity。"
            />
            <SettingsRow
              label="仅分析所选会话的工具记录"
              hint="不读取磁盘、不保存聊天正文。未识别的 shell 命令不计入；写入未区分新增或覆盖时按修改记录。未完成包括进行中、失败和取消的请求。工作区内文件支持一键在 Paseo 文件面板中打开并定位行号。"
            />
            <SettingsRow
              label="最新轮跟随新消息"
              hint="当前 Paseo SDK 仍未提供随对话滚动联动或反向定位消息的接口。"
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
