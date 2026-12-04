import { View } from "react-native";
import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { SettingsActionBar, SettingsStateGate, useDraftSettings } from "../../../kit/client";
import { promptManagerPreferences } from "../shared/settings";

const WIDE_LAYOUT_OPTIONS = [
  { label: "左右双栏（正文与配置并排）", value: "split" },
  { label: "上下单列（经典排布）", value: "stacked" },
] as const;

const FONT_SIZE_OPTIONS = [
  { label: "紧凑 (13.5px)", value: "compact" },
  { label: "标准 (15px)", value: "standard" },
  { label: "较大 (16.5px)", value: "large" },
] as const;

const COMPACT_INTERACTION_OPTIONS = [
  { label: "聚焦弹窗配置", value: "modal" },
  { label: "原地展开卡片", value: "inline" },
] as const;

export function PromptManagerSettings({ theme, layout }: PluginSurfaceProps) {
  const controller = useDraftSettings(promptManagerPreferences, {
    savedMessage: "配置已保存并立即生效。",
  });
  const disabled = controller.busy || controller.stale;

  return (
    <View
      testID="prompt-manager-settings"
      style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}
    >
      <SettingsSection title="生效说明">
        <SettingsCard>
          <SettingsRow
            label="保存后立即生效，无需重载插件"
            hint="偏好按当前宿主保存并由同一宿主的客户端共享。功能关闭时也可预先配置；功能启停开关仍需在功能集重载生效。"
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取 Prompt 管理器配置…"
        errorLabel="无法读取 Prompt 管理器配置"
        invalidResetLabel="恢复默认 Prompt 管理器配置"
      >
        {(draft) => (
          <>
            <SettingsSection title="编辑区布局与排版">
              <SettingsCard>
                <SettingsSelect
                  testID="pm-setting-wide-layout"
                  label="宽屏编辑区布局"
                  hint="左右双栏让正文与占位符配置各自独立滚动；上下单列时正文随内容自动增高。"
                  value={draft.wideEditorLayout}
                  options={WIDE_LAYOUT_OPTIONS}
                  disabled={disabled}
                  onValueChange={(wideEditorLayout) => controller.patchDraft({ wideEditorLayout })}
                />
                <SettingsSelect
                  testID="pm-setting-font-size"
                  label="正文字号"
                  hint="统一调整模板正文输入框与窄屏标注视图的字号与行高。"
                  value={draft.editorFontSize}
                  options={FONT_SIZE_OPTIONS}
                  disabled={disabled}
                  onValueChange={(editorFontSize) => controller.patchDraft({ editorFontSize })}
                />
                <SettingsSwitch
                  testID="pm-setting-highlight"
                  label="正文内占位符实时加粗高亮"
                  hint="在 Web / 桌面端正文输入框中将已识别的 {{占位符}} 与 {{?可选行}} 加粗并同色高亮；关闭后使用纯文本显示。"
                  value={draft.highlightPlaceholdersInEditor}
                  disabled={disabled}
                  onValueChange={(highlightPlaceholdersInEditor) =>
                    controller.patchDraft({ highlightPlaceholdersInEditor })}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title="占位符交互与联动">
              <SettingsCard>
                <SettingsSwitch
                  testID="pm-setting-insert-cursor"
                  label="在光标位置插入占位符"
                  hint="开启时快捷插入按钮与重插未引用配置会写入当前光标/选区；关闭时追加到正文末尾。"
                  value={draft.insertAtCursor}
                  disabled={disabled}
                  onValueChange={(insertAtCursor) => controller.patchDraft({ insertAtCursor })}
                />
                <SettingsSwitch
                  testID="pm-setting-cursor-sync"
                  label="光标命中占位符时自动联动"
                  hint="光标移入正文中 {{...}} 时显示顶部光标上下文条，宽屏下自动滚动并展开右侧对应配置卡片。"
                  value={draft.cursorSyncPlaceholder}
                  disabled={disabled}
                  onValueChange={(cursorSyncPlaceholder) => controller.patchDraft({ cursorSyncPlaceholder })}
                />
                <SettingsSelect
                  testID="pm-setting-compact-interaction"
                  label="窄屏占位符配置方式"
                  hint="compact 窄屏下点击占位符卡片或标注胶囊时，使用聚焦弹窗还是原地展开卡片。"
                  value={draft.compactPlaceholderInteraction}
                  options={COMPACT_INTERACTION_OPTIONS}
                  disabled={disabled}
                  onValueChange={(compactPlaceholderInteraction) =>
                    controller.patchDraft({ compactPlaceholderInteraction })}
                />
                <SettingsSwitch
                  testID="pm-setting-compact-annotate"
                  label="窄屏启用「标注点选」视图"
                  hint="compact 窄屏下提供「编辑 / 标注点选」双视图切换，可直接点击正文彩色占位符胶囊配置。"
                  value={draft.compactAnnotateMode}
                  disabled={disabled}
                  onValueChange={(compactAnnotateMode) => controller.patchDraft({ compactAnnotateMode })}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title="占位符卡片展示">
              <SettingsCard>
                <SettingsSwitch
                  testID="pm-setting-collapsed-summary"
                  label="折叠卡片显示关键配置摘要"
                  hint="占位符折叠态展示行号、出现次数、默认值、选项数、展开预览与嵌套占位符。"
                  value={draft.showCollapsedSummary}
                  disabled={disabled}
                  onValueChange={(showCollapsedSummary) => controller.patchDraft({ showCollapsedSummary })}
                />
                <SettingsSwitch
                  testID="pm-setting-locate-btn"
                  label="显示「定位到正文」按钮"
                  hint="在占位符卡片上显示定位按钮，点击后聚焦并选中正文中的对应占位符（多处出现时循环跳转）。"
                  value={draft.showLocateButton}
                  disabled={disabled}
                  onValueChange={(showLocateButton) => controller.patchDraft({ showLocateButton })}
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
  id: "prompt-manager-settings",
  title: "Prompt 管理器",
  icon: "Sparkles",
  Component: PromptManagerSettings,
} satisfies PluginSettingsScreenContribution;
