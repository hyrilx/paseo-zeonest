import { Text, View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsInput, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import {
  SettingsActionBar,
  SettingsStateGate,
  useDraftSettings,
  type DraftParseResult,
} from "../../../kit/client";
import { preferences, preferencesSchema, type Preferences } from "../shared/settings";

interface ChatHistoryDraft {
  defaultExpanded: boolean;
  previewLength: string;
  pageSize: string;
}

function toDraft(values: Preferences): ChatHistoryDraft {
  return {
    defaultExpanded: values.defaultExpanded,
    previewLength: String(values.previewLength),
    pageSize: String(values.pageSize),
  };
}

function parseDraft(draft: ChatHistoryDraft): DraftParseResult<Preferences> {
  const integer = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN);
  const parsed = preferencesSchema.safeParse({
    defaultExpanded: draft.defaultExpanded,
    previewLength: integer(draft.previewLength),
    pageSize: integer(draft.pageSize),
  });
  if (!parsed.success) {
    return { ok: false, error: "预览长度需为 0–20000 的整数，每页条数需为 10–200 的整数。" };
  }
  return { ok: true, data: parsed.data };
}

export function ChatHistorySettings({ theme, layout }: PluginSurfaceProps) {
  const controller = useDraftSettings(preferences, {
    toDraft,
    parseDraft,
    savedMessage: "历史显示配置已保存并同步到客户端。",
  });
  const disabled = controller.busy || controller.stale;

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
        配置保存在当前宿主，保存后通过 Paseo 推送到显示历史的客户端，无需重载插件。功能开关仍需整体重载。
      </Text>

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取历史显示配置…"
        errorLabel="无法读取历史显示配置"
        invalidResetLabel="恢复默认历史显示配置"
      >
        {(draft) => (
          <SettingsSection title="历史显示">
            <SettingsCard>
              <SettingsSwitch
                label="默认展开历史"
                hint="未手动切换的折叠区跟随此设置；手动展开或收起后保留当前选择。"
                value={draft.defaultExpanded}
                onValueChange={(defaultExpanded) => controller.patchDraft({ defaultExpanded })}
                disabled={disabled}
              />
              <SettingsInput
                key={`previewLength:${controller.epoch}`}
                label="单条预览长度"
                hint="0–20000 字符，默认 1800；填 0 直接显示全文。助手消息的预览也使用 Markdown。"
                initialValue={draft.previewLength}
                onChangeText={(previewLength) => controller.patchDraft({ previewLength })}
                disabled={disabled}
              />
              <SettingsInput
                key={`pageSize:${controller.epoch}`}
                label="每次显示条数"
                hint="10–200 条，默认 40；包含 Meta、消息和操作。"
                initialValue={draft.pageSize}
                onChangeText={(pageSize) => controller.patchDraft({ pageSize })}
                disabled={disabled}
              />
            </SettingsCard>
          </SettingsSection>
        )}
      </SettingsStateGate>

      <SettingsActionBar
        controller={controller}
        theme={theme}
        layout={layout}
        hint="保存后即时同步到当前宿主客户端，无需重载插件。"
      />
    </View>
  );
}
