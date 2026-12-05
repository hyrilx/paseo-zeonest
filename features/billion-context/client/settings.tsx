import { Text, View } from "react-native";
import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsInput, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import {
  SettingsActionBar,
  SettingsStateGate,
  useDraftSettings,
  type DraftParseResult,
} from "../../../kit/client";
import { preferences, preferencesSchema, type Preferences } from "../shared/settings";
import { settingsScreenId } from "../shared/managed-contracts";
import { ServiceControls } from "./service-controls";

function toDraft(values: Preferences): Preferences {
  return {
    serverOrigin: values.serverOrigin,
    biliCommand: values.biliCommand,
    browserOrigin: values.browserOrigin,
  };
}

function parseDraft(draft: Preferences): DraftParseResult<Preferences> {
  const parsed = preferencesSchema.safeParse(draft);
  if (parsed.success) return { ok: true, data: parsed.data };
  const message = parsed.error.issues.map((issue) => issue.message).filter(Boolean).join("；");
  return { ok: false, error: message || "启动器配置格式无效，请检查输入项。" };
}

function DashboardSettingsContent({ theme, layout, host }: PluginSurfaceProps) {
  const controller = useDraftSettings(preferences, {
    toDraft,
    parseDraft,
    savedMessage: "已保存。访问地址下次打开入口时生效；命令路径下次启动服务时生效。",
  });
  const disabled = controller.busy || controller.stale;

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <SettingsCard>
        <SettingsRow
          label="总览与会话详情入口"
          hint="启用并整体重载 Zeonest 后，侧边栏显示总览入口。在当前会话的 Command Center 搜索「Billion Context」或「上下文详情」，直接打开会话详情。"
        />
        <SettingsRow
          label="独立托管服务"
          hint="每个 Paseo daemon 共用一个独立 Bili。首次随机分配端口，之后沿用；新打开的 Pi 自动关闭 inline 并附加固定地址。服务不可用时阻止 Pi 启动，不回退到其他实例。"
        />
      </SettingsCard>

      <ServiceControls key={host.id} theme={theme} />

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取启动器配置…"
        errorLabel="无法读取启动器配置"
        invalidResetLabel="恢复启动器默认配置"
      >
        {(draft) => (
          <SettingsSection title="启动器配置">
            <SettingsCard>
              <SettingsInput
                key={`biliCommand:${controller.epoch}`}
                label="Bili 可执行文件"
                initialValue={draft.biliCommand}
                onChangeText={(biliCommand) => controller.patchDraft({ biliCommand })}
                disabled={disabled}
                hint="默认 bili，使用 Paseo daemon 的 PATH。找不到时填写绝对路径，不附加命令参数；需要预先安装 Bili 和 Pi 的 Billion Context 扩展。更换命令后，下次启动或显式重启服务时使用。"
              />
              <SettingsInput
                key={`browserOrigin:${controller.epoch}`}
                label="客户端访问地址（可选）"
                initialValue={draft.browserOrigin}
                onChangeText={(browserOrigin) => controller.patchDraft({ browserOrigin })}
                disabled={disabled}
                hint="留空使用托管服务地址。可用 http://my-host:{port} 展开为固定服务端口；固定转发端口请填写数字。地址须指向同一实例，本功能不会建立隧道。"
              />
            </SettingsCard>
          </SettingsSection>
        )}
      </SettingsStateGate>

      <SettingsActionBar
        controller={controller}
        theme={theme}
        layout={layout}
        hint="访问地址下次打开入口时生效；命令路径下次启动服务时生效。"
      />

      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
        已运行的 Pi 不会被自动中断或重开。首次切换到托管模式、或强制更换端口后，请在空闲时重新打开旧 Pi。会话仍按 provider session ID 精确查询，不跳转到最近会话。配置页在功能关闭时仍可使用。
      </Text>
    </View>
  );
}

export function DashboardSettings(props: PluginSurfaceProps) {
  return <DashboardSettingsContent key={props.host.id} {...props} />;
}

export default {
  id: settingsScreenId,
  title: "Billion Context",
  icon: "ChartPie",
  Component: DashboardSettings,
} satisfies PluginSettingsScreenContribution;
