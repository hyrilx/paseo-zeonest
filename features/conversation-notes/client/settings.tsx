import { View } from "react-native";
import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { SettingsActionBar, SettingsStateGate, useDraftSettings } from "../../../kit/client";
import { preferences } from "../shared/settings";

const viewOptions = [
  { label: "编辑", value: "edit" },
  { label: "分栏（宽屏）", value: "split" },
  { label: "预览", value: "preview" },
] as const;

const sizeOptions = [
  { label: "小", value: "small" },
  { label: "标准", value: "standard" },
  { label: "大", value: "large" },
] as const;

const fontOptions = [
  { label: "系统默认（易读）", value: "sans" },
  { label: "等宽字体（Markdown 对齐）", value: "mono" },
] as const;

export function NotesSettings({ theme, layout }: PluginSurfaceProps) {
  const controller = useDraftSettings(preferences, {
    savedMessage: "笔记偏好已保存，立即生效。",
  });
  const disabled = controller.busy || controller.stale;

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取笔记配置…"
        errorLabel="无法读取笔记配置"
        invalidResetLabel="恢复默认笔记配置"
      >
        {(draft) => (
          <>
            <SettingsSection title="视图与排版">
              <SettingsCard>
                <SettingsSelect
                  label="打开时的默认视图"
                  hint="选择「分栏」时，宽屏笔记中心自动并排展示编辑与实时预览；浮窗与窄屏自动回退为编辑。"
                  value={draft.defaultView}
                  options={viewOptions}
                  disabled={disabled}
                  onValueChange={(defaultView) => controller.patchDraft({ defaultView })}
                />
                <SettingsSelect
                  label="编辑字号"
                  value={draft.editorSize}
                  options={sizeOptions}
                  disabled={disabled}
                  onValueChange={(editorSize) => controller.patchDraft({ editorSize })}
                />
                <SettingsSelect
                  label="编辑字体"
                  hint="中文与自然语言记录推荐使用系统默认字体；偏重表格与代码排版时可切换为等宽字体。"
                  value={draft.editorFont}
                  options={fontOptions}
                  disabled={disabled}
                  onValueChange={(editorFont) => controller.patchDraft({ editorFont })}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title="编辑辅助">
              <SettingsCard>
                <SettingsSwitch
                  label="显示 Markdown 工具栏"
                  hint="隐藏后仍可通过键盘快捷键（⌘B / ⌘I / ⌘E / ⌘S）或直接输入 Markdown 语法。"
                  value={draft.showToolbar}
                  disabled={disabled}
                  onValueChange={(showToolbar) => controller.patchDraft({ showToolbar })}
                />
                <SettingsSwitch
                  label="回车自动续行列表与待办"
                  hint="在无序列表、有序列表或待办项末尾按回车时自动延续下一项，空项再按回车自动退出列表。"
                  value={draft.autoContinueList}
                  disabled={disabled}
                  onValueChange={(autoContinueList) => controller.patchDraft({ autoContinueList })}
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
        hint="保存后立即生效，无需重载插件。"
      />
    </View>
  );
}

export default {
  id: "conversation-notes-settings",
  title: "会话笔记",
  icon: "FileText",
  Component: NotesSettings,
} satisfies PluginSettingsScreenContribution;
