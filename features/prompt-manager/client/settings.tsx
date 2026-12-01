import { useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  useSettings,
  type PluginSettingsScreenContribution,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import {
  defaultPromptManagerPreferences,
  promptManagerPreferences,
  type PromptManagerPreferences,
} from "../shared/settings";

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

function samePreferences(left: PromptManagerPreferences, right: PromptManagerPreferences): boolean {
  return (
    left.wideEditorLayout === right.wideEditorLayout &&
    left.editorFontSize === right.editorFontSize &&
    left.highlightPlaceholdersInEditor === right.highlightPlaceholdersInEditor &&
    left.insertAtCursor === right.insertAtCursor &&
    left.cursorSyncPlaceholder === right.cursorSyncPlaceholder &&
    left.compactPlaceholderInteraction === right.compactPlaceholderInteraction &&
    left.compactAnnotateMode === right.compactAnnotateMode &&
    left.showCollapsedSummary === right.showCollapsedSummary &&
    left.showLocateButton === right.showLocateButton
  );
}

export function PromptManagerSettings({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(promptManagerPreferences);
  const [draft, setDraft] = useState<{ values: PromptManagerPreferences; revision: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const lock = useRef(false);

  const disabled = busy || settings.saving;
  const values = draft?.values ?? (settings.status === "ready" ? settings.values : null);
  const stale = settings.status === "ready" && draft !== null && draft.revision !== settings.revision;
  const saveFailed = settings.saveError !== null && !stale && (draft !== null || settings.status === "invalid");
  const isDefault = values !== null && samePreferences(values, defaultPromptManagerPreferences);

  function update(patch: Partial<PromptManagerPreferences>) {
    if (settings.status !== "ready" || disabled || stale) return;
    setNotice(null);
    setDraft((current) => {
      const next = { ...(current?.values ?? settings.values), ...patch };
      return samePreferences(next, settings.values)
        ? null
        : { values: next, revision: current?.revision ?? settings.revision };
    });
  }

  function applyDefaultsToDraft() {
    if (settings.status !== "ready" || disabled || stale) return;
    setNotice(null);
    setDraft(
      samePreferences(defaultPromptManagerPreferences, settings.values)
        ? null
        : { values: { ...defaultPromptManagerPreferences }, revision: settings.revision },
    );
  }

  async function run(action: () => Promise<unknown>) {
    if (lock.current || settings.saving) return;
    lock.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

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

      {settings.status === "ready" && values ? (
        <>
          <SettingsSection title="编辑区布局与排版">
            <SettingsCard>
              <SettingsSelect
                testID="pm-setting-wide-layout"
                label="宽屏编辑区布局"
                hint="左右双栏让正文与占位符配置各自独立滚动；上下单列时正文随内容自动增高。"
                value={values.wideEditorLayout}
                options={WIDE_LAYOUT_OPTIONS}
                disabled={disabled || stale}
                onValueChange={(wideEditorLayout) => update({ wideEditorLayout })}
              />
              <SettingsSelect
                testID="pm-setting-font-size"
                label="正文字号"
                hint="统一调整模板正文输入框与窄屏标注视图的字号与行高。"
                value={values.editorFontSize}
                options={FONT_SIZE_OPTIONS}
                disabled={disabled || stale}
                onValueChange={(editorFontSize) => update({ editorFontSize })}
              />
              <SettingsSwitch
                testID="pm-setting-highlight"
                label="正文内占位符实时加粗高亮"
                hint="在 Web / 桌面端正文输入框中将已识别的 {{占位符}} 与 {{?可选行}} 加粗并同色高亮；关闭后使用纯文本显示。"
                value={values.highlightPlaceholdersInEditor}
                disabled={disabled || stale}
                onValueChange={(highlightPlaceholdersInEditor) => update({ highlightPlaceholdersInEditor })}
              />
            </SettingsCard>
          </SettingsSection>

          <SettingsSection title="占位符交互与联动">
            <SettingsCard>
              <SettingsSwitch
                testID="pm-setting-insert-cursor"
                label="在光标位置插入占位符"
                hint="开启时快捷插入按钮与重插未引用配置会写入当前光标/选区；关闭时追加到正文末尾。"
                value={values.insertAtCursor}
                disabled={disabled || stale}
                onValueChange={(insertAtCursor) => update({ insertAtCursor })}
              />
              <SettingsSwitch
                testID="pm-setting-cursor-sync"
                label="光标命中占位符时自动联动"
                hint="光标移入正文中 {{...}} 时显示顶部光标上下文条，宽屏下自动滚动并展开右侧对应配置卡片。"
                value={values.cursorSyncPlaceholder}
                disabled={disabled || stale}
                onValueChange={(cursorSyncPlaceholder) => update({ cursorSyncPlaceholder })}
              />
              <SettingsSelect
                testID="pm-setting-compact-interaction"
                label="窄屏占位符配置方式"
                hint="compact 窄屏下点击占位符卡片或标注胶囊时，使用聚焦弹窗还是原地展开卡片。"
                value={values.compactPlaceholderInteraction}
                options={COMPACT_INTERACTION_OPTIONS}
                disabled={disabled || stale}
                onValueChange={(compactPlaceholderInteraction) => update({ compactPlaceholderInteraction })}
              />
              <SettingsSwitch
                testID="pm-setting-compact-annotate"
                label="窄屏启用「标注点选」视图"
                hint="compact 窄屏下提供「编辑 / 标注点选」双视图切换，可直接点击正文彩色占位符胶囊配置。"
                value={values.compactAnnotateMode}
                disabled={disabled || stale}
                onValueChange={(compactAnnotateMode) => update({ compactAnnotateMode })}
              />
            </SettingsCard>
          </SettingsSection>

          <SettingsSection title="占位符卡片展示">
            <SettingsCard>
              <SettingsSwitch
                testID="pm-setting-collapsed-summary"
                label="折叠卡片显示关键配置摘要"
                hint="占位符折叠态展示行号、出现次数、默认值、选项数、展开预览与嵌套占位符。"
                value={values.showCollapsedSummary}
                disabled={disabled || stale}
                onValueChange={(showCollapsedSummary) => update({ showCollapsedSummary })}
              />
              <SettingsSwitch
                testID="pm-setting-locate-btn"
                label="显示「定位到正文」按钮"
                hint="在占位符卡片上显示定位按钮，点击后聚焦并选中正文中的对应占位符（多处出现时循环跳转）。"
                value={values.showLocateButton}
                disabled={disabled || stale}
                onValueChange={(showLocateButton) => update({ showLocateButton })}
              />
            </SettingsCard>
          </SettingsSection>

          <SettingsCard>
            <SettingsAction
              testID="pm-setting-save"
              label="保存编辑器偏好"
              hint={draft ? "有未保存的配置修改。" : "当前配置已与宿主同步。"}
              actionLabel={disabled ? "保存中…" : "保存"}
              disabled={disabled || stale || !draft}
              onPress={() => {
                if (!draft || stale) return;
                void run(async () => {
                  const ok = await settings.save(draft.values, draft.revision);
                  if (ok) {
                    setDraft(null);
                    setNotice("配置已保存并立即生效。");
                  }
                });
              }}
            />
            <SettingsAction
              testID="pm-setting-defaults"
              label="恢复全部推荐默认交互"
              actionLabel="使用默认值"
              disabled={disabled || stale || isDefault}
              onPress={applyDefaultsToDraft}
            />
            {draft ? (
              <SettingsAction
                testID="pm-setting-discard"
                label="放弃本次修改"
                actionLabel="放弃"
                disabled={disabled}
                onPress={() => {
                  setDraft(null);
                  setNotice(null);
                }}
              />
            ) : null}
          </SettingsCard>
        </>
      ) : (
        <SettingsCard>
          <SettingsRow
            label={settings.status === "loading" ? "正在读取 Prompt 管理器配置…" : "无法读取 Prompt 管理器配置"}
            hint={settings.status === "error" || settings.status === "invalid" ? settings.error : undefined}
          />
          {settings.status === "invalid" ? (
            <SettingsAction
              testID="pm-setting-reset"
              label="配置格式无效"
              actionLabel="恢复默认"
              disabled={disabled}
              onPress={() => {
                void run(async () => {
                  if (await settings.reset()) {
                    setDraft(null);
                    setNotice("已恢复默认配置。");
                  }
                });
              }}
            />
          ) : null}
        </SettingsCard>
      )}

      {stale ? (
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusWarning }}>
          其他客户端已更新配置。放弃本次修改或重新读取后可继续设置。
        </Text>
      ) : null}

      {saveFailed ? (
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>
          保存失败{settings.saveError ? `：${settings.saveError}` : ""}。可以重试或重新读取宿主配置。
        </Text>
      ) : null}

      {notice ? (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foregroundMuted }}>
          {notice}
        </Text>
      ) : null}

      {(settings.status === "error" || settings.status === "invalid" || saveFailed || stale) ? (
        <SettingsCard>
          <SettingsAction
            testID="pm-setting-reload"
            label="宿主配置"
            actionLabel="重新读取"
            disabled={disabled}
            onPress={() => {
              void run(async () => {
                await settings.reload();
                setDraft(null);
                setNotice(null);
              });
            }}
          />
        </SettingsCard>
      ) : null}
    </View>
  );
}

export default {
  id: "prompt-manager-settings",
  title: "Prompt 管理器",
  icon: "Sparkles",
  Component: PromptManagerSettings,
} satisfies PluginSettingsScreenContribution;
