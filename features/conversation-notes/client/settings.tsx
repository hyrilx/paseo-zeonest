import { View } from "react-native";
import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { SettingsActionBar, SettingsStateGate, useDraftSettings } from "../../../kit/client";
import { preferences } from "../shared/settings";

const viewOptions = [
  { label: "编辑", value: "edit" },
  { label: "预览", value: "preview" },
] as const;

const sizeOptions = [
  { label: "小", value: "small" },
  { label: "标准", value: "standard" },
  { label: "大", value: "large" },
] as const;

export function NotesSettings({ theme, layout }: PluginSurfaceProps) {
  const controller = useDraftSettings(preferences, {
    savedMessage: "笔记偏好已保存，下次打开笔记时生效。",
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
          <SettingsSection title="笔记偏好">
            <SettingsCard>
              <SettingsSelect
                label="打开时的视图"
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
              <SettingsSwitch
                label="显示 Markdown 工具栏"
                value={draft.showToolbar}
                disabled={disabled}
                onValueChange={(showToolbar) => controller.patchDraft({ showToolbar })}
              />
            </SettingsCard>
          </SettingsSection>
        )}
      </SettingsStateGate>

      <SettingsActionBar
        controller={controller}
        theme={theme}
        layout={layout}
        hint="保存后，下次打开笔记时生效。"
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
