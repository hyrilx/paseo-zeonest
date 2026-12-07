import { Text, View } from "react-native";
import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { SettingsActionBar, SettingsStateGate, useDraftSettings } from "../../../kit/client";
import {
  pillStyleOptions,
  preferences,
  providerScopeOptions,
  timelineModeOptions,
} from "../shared/settings";

export function AgyStepsSettings({ theme, layout }: PluginSurfaceProps) {
  const controller = useDraftSettings(preferences, {
    savedMessage: "已保存，约 2 秒内生效。",
  });
  const disabled = controller.busy || controller.stale;

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
        为 Antigravity（agy）会话的 update_steps 步骤更新提供输入框上方独立任务列表胶囊与进度浮层。配置保存后约 2 秒内生效，无需重载插件；功能启停仍需整体重载 Zeonest。
      </Text>

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取 Agy 步骤任务列表配置…"
        errorLabel="无法读取 Agy 步骤任务列表配置"
        invalidResetLabel="恢复默认显示配置"
      >
        {(draft) => (
          <>
            <SettingsSection title="输入框上方胶囊">
              <SettingsCard>
                <SettingsSelect
                  label="胶囊显示格式"
                  hint="默认仅显示简洁进度（如「任务 2/5」），避免胶囊宽度受限时截断标题；也可切换为附带当前进行中步骤标题。"
                  value={draft.pillStyle}
                  options={pillStyleOptions}
                  disabled={disabled}
                  onValueChange={(pillStyle) => controller.patchDraft({ pillStyle })}
                />
                <SettingsSwitch
                  label="全部完成后自动隐藏胶囊"
                  hint="开启后，所有步骤均为已完成或已跳过且无失败时收起胶囊；默认保留便于随时点击回顾。"
                  value={draft.hideWhenAllDone}
                  disabled={disabled}
                  onValueChange={(hideWhenAllDone) => controller.patchDraft({ hideWhenAllDone })}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title="时间线与匹配范围">
              <SettingsCard>
                <SettingsSelect
                  label="时间线中的 update_steps 展示"
                  hint="默认保留 Paseo 原生工具调用展示以保持紧凑行距；也可按需切换为折叠步骤摘要行（受宿主插件行外层间距影响行距略宽）或在时间线中隐藏。"
                  value={draft.timelineMode}
                  options={timelineModeOptions}
                  disabled={disabled}
                  onValueChange={(timelineMode) => controller.patchDraft({ timelineMode })}
                />
                <SettingsSelect
                  label="会话匹配范围"
                  hint="默认仅监听 antigravity / agy 及其派生命名的 provider；若使用自定义名称的 Antigravity profile，可切为全部。"
                  value={draft.providerScope}
                  options={providerScopeOptions}
                  disabled={disabled}
                  onValueChange={(providerScope) => controller.patchDraft({ providerScope })}
                />
              </SettingsCard>
            </SettingsSection>
          </>
        )}
      </SettingsStateGate>

      <SettingsActionBar
        controller={controller}
        theme={theme}
        layout={layout}
        hint="保存后约 2 秒内生效，无需重载插件。"
      />

      <SettingsSection title="工作方式与数据范围">
        <SettingsCard>
          <SettingsRow
            label="识别 update_steps 完整快照"
            hint="自动解析 Antigravity 的 update_steps 工具调用（支持 pending / in_progress / done / skipped / failed 五种状态与多步骤并行进行中），失败或取消的工具调用不会覆盖已有清单。"
          />
          <SettingsRow
            label="历史回填与实时跟随"
            hint="打开会话时从时间线尾部回填最近一次有效步骤快照，并实时跟随后续更新、重连与对话回退（rewind）。未调用过 update_steps 或清单被清空时，不在输入框上方占位。"
          />
          <SettingsRow
            label="纯客户端观测"
            hint="仅通过 Paseo 原生客户端 API 观察活动会话与时间线，不注入进程、不修改 provider 配置、不读写磁盘或连接外部网络。"
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}

export default {
  id: "agy-steps-settings",
  title: "Agy 步骤任务列表",
  icon: "ListTodo",
  Component: AgyStepsSettings,
} satisfies PluginSettingsScreenContribution;
