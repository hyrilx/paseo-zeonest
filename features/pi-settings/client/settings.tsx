import { useEffect, useState } from "react";
import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsInput, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import {
  SettingsActionBar,
  SettingsStateGate,
  useDraftSettings,
  type DraftParseResult,
} from "../../../kit/client";
import { readPreferences } from "../shared/contracts";
import { piHostPreferences, piHostPreferencesSchema, type PiHostPreferences } from "../shared/settings";

function parsePiPreferences(draft: PiHostPreferences): DraftParseResult<PiHostPreferences> {
  const agentDir = draft.agentDir.trim();
  const piExecutable = draft.piExecutable.trim() || "pi";
  if (agentDir && !agentDir.startsWith("/") && !agentDir.startsWith("~/") && !/^[A-Za-z]:[\\/]/.test(agentDir)) {
    return { ok: false, error: "Pi agent 目录必须是绝对路径或以 ~/ 开头，留空使用宿主默认目录。" };
  }
  if (/[\r\n\u0000]/.test(piExecutable)) {
    return { ok: false, error: "Pi 可执行文件路径包含非法字符。" };
  }
  const parsed = piHostPreferencesSchema.safeParse({
    agentDir,
    piExecutable,
    confirmDiff: draft.confirmDiff,
  });
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).filter(Boolean).join("；");
    return { ok: false, error: message || "Pi 偏好格式无效，请检查输入项。" };
  }
  return { ok: true, data: parsed.data };
}

export function PiPluginPreferences(props: PluginSurfaceProps) {
  return <Preferences key={props.host.id} {...props} />;
}

function Preferences({ theme, layout }: PluginSurfaceProps) {
  const controller = useDraftSettings(piHostPreferences, {
    parseDraft: parsePiPreferences,
    savedMessage: "偏好已保存并立即生效。各 Paseo 宿主的偏好彼此独立。",
  });
  const readPrefs = useRpc(readPreferences);
  const [defaultDir, setDefaultDir] = useState("");

  useEffect(() => {
    let active = true;
    void readPrefs({}).then((result) => {
      if (active) setDefaultDir(result.defaultAgentDir);
    }).catch(() => {});
    return () => { active = false; };
  }, [readPrefs]);

  const disabled = controller.busy || controller.stale;

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取 Pi 设置偏好…"
        errorLabel="无法读取 Pi 设置偏好"
        invalidResetLabel="重置为默认偏好"
      >
        {(draft) => (
          <>
            <SettingsSection title="Pi 环境与目录">
              <SettingsCard>
                <SettingsInput
                  key={`agentDir:${controller.epoch}`}
                  label="Pi agent 目录"
                  hint={`留空自动发现（当前默认：${defaultDir || "~/.pi/agent"}）。修改后仅影响本宿主的 Pi 设置读写，不污染日常配置。`}
                  initialValue={draft.agentDir}
                  placeholder={defaultDir || "~/.pi/agent"}
                  disabled={disabled}
                  onChangeText={(agentDir) => controller.patchDraft({ agentDir })}
                />
                <SettingsInput
                  key={`piExecutable:${controller.epoch}`}
                  label="Pi 可执行文件"
                  hint="用于读取内置供应商目录、测试模型、探测 MCP 和托管包命令（默认 pi）。"
                  initialValue={draft.piExecutable}
                  placeholder="pi"
                  disabled={disabled}
                  onChangeText={(piExecutable) => controller.patchDraft({ piExecutable })}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title="写入保护">
              <SettingsCard>
                <SettingsSwitch
                  label="写入前审阅 diff"
                  hint="开启后，每次修改配置文件前弹窗展示 unified diff 并确认；关闭后预检通过直接应用，版本冲突仍会拦截。"
                  value={draft.confirmDiff}
                  disabled={disabled}
                  onValueChange={(confirmDiff) => controller.patchDraft({ confirmDiff })}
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
        hint="保存到当前 Paseo 宿主配置，不向 Pi 目录写入额外文件。"
      />
    </View>
  );
}

export default {
  id: "pi-settings-settings",
  title: "Pi 设置插件",
  icon: "Settings2",
  Component: PiPluginPreferences,
} satisfies PluginSettingsScreenContribution;
