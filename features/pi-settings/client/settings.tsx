import { useEffect, useState } from "react";
import type { PluginSettingsScreenContribution, PluginSurfaceProps, SettingsState } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { ScrollView, SettingsAction, SettingsCard, SettingsInput, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { readPreferences } from "../shared/contracts";
import { piHostPreferences, piHostPreferencesSchema, type PiHostPreferences } from "../shared/settings";
import { Caption } from "./layout";

type ReadyState = Extract<SettingsState<typeof piHostPreferencesSchema>, { status: "ready" }>;

function PreferencesForm({
  state,
  defaultDir,
  theme,
  save,
  saving,
}: {
  state: ReadyState;
  defaultDir: string;
  theme: PluginSurfaceProps["theme"];
  save(values: PiHostPreferences, revision: string): Promise<void>;
  saving: boolean;
}) {
  const [revision] = useState(state.revision);
  const [agentDir, setAgentDir] = useState(state.values.agentDir);
  const [piExecutable, setPiExecutable] = useState(state.values.piExecutable);
  const [confirmDiff, setConfirmDiff] = useState(state.values.confirmDiff);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const dirty = agentDir !== state.values.agentDir || piExecutable !== state.values.piExecutable || confirmDiff !== state.values.confirmDiff;

  async function onSave() {
    setError(null);
    setNotice(null);
    const trimmedDir = agentDir.trim();
    const trimmedExe = piExecutable.trim() || "pi";
    if (trimmedDir && !trimmedDir.startsWith("/") && !trimmedDir.startsWith("~/") && !/^[A-Za-z]:[\\/]/.test(trimmedDir)) {
      setError("Pi agent 目录必须是绝对路径或以 ~/ 开头，留空使用宿主默认目录。");
      return;
    }
    if (/[\r\n\u0000]/.test(trimmedExe)) {
      setError("Pi 可执行文件路径包含非法字符。");
      return;
    }
    try {
      await save({ agentDir: trimmedDir, piExecutable: trimmedExe, confirmDiff }, revision);
      setNotice("偏好已保存并立即生效。各 Paseo 宿主的偏好彼此独立。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存偏好失败，请刷新后重试。");
    }
  }

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="Pi 环境与目录">
        <SettingsCard>
          <SettingsInput
            label="Pi agent 目录"
            hint={`留空自动发现（当前默认：${defaultDir || "~/.pi/agent"}）。修改后仅影响本宿主的 Pi 设置读写，不污染日常配置。`}
            initialValue={agentDir}
            placeholder={defaultDir || "~/.pi/agent"}
            disabled={saving}
            onChangeText={(value) => { setAgentDir(value); setNotice(null); }}
          />
          <SettingsInput
            label="Pi 可执行文件"
            hint="用于读取内置供应商目录、测试模型、探测 MCP 和托管包命令（默认 pi）。"
            initialValue={piExecutable}
            placeholder="pi"
            disabled={saving}
            onChangeText={(value) => { setPiExecutable(value); setNotice(null); }}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="写入保护">
        <SettingsCard>
          <SettingsSwitch
            label="写入前审阅 diff"
            hint="开启后，每次修改配置文件前弹窗展示 unified diff 并确认；关闭后预检通过直接应用，版本冲突仍会拦截。"
            value={confirmDiff}
            disabled={saving}
            onValueChange={(value) => { setConfirmDiff(value); setNotice(null); }}
          />
        </SettingsCard>
      </SettingsSection>
      {state.revision !== revision && (
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
          偏好已在其他客户端更新，当前草稿仍保留；请重新进入页面以同步最新版本。
        </Text>
      )}
      {error && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{error}</Text>}
      {notice && <Caption theme={theme} tone="success">{notice}</Caption>}
      <SettingsCard>
        <SettingsAction
          label="保存 Pi 设置偏好"
          hint="保存到当前 Paseo 宿主配置，不向 Pi 目录写入额外文件。"
          actionLabel={saving ? "保存中…" : "保存偏好"}
          disabled={saving || !dirty}
          onPress={() => { void onSave(); }}
        />
      </SettingsCard>
    </View>
  );
}

export function PiPluginPreferences(props: PluginSurfaceProps) {
  return <Preferences key={props.host.id} {...props} />;
}

function Preferences({ theme }: PluginSurfaceProps) {
  const settings = useSettings(piHostPreferences);
  const readPrefs = useRpc(readPreferences);
  const [defaultDir, setDefaultDir] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void readPrefs({}).then((result) => {
      if (active) setDefaultDir(result.defaultAgentDir);
    }).catch(() => {});
    return () => { active = false; };
  }, [readPrefs]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 12 }}>
      {settings.status === "loading" && <Caption theme={theme}>正在读取 Pi 设置偏好…</Caption>}
      {settings.status === "error" && (
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
          无法读取偏好：{settings.error}
        </Text>
      )}
      {settings.status === "invalid" && (
        <View style={{ gap: 10 }}>
          <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
            偏好数据无效：{settings.error}
          </Text>
          <SettingsCard>
            <SettingsAction
              label="重置为默认偏好"
              actionLabel={saving ? "重置中…" : "重置"}
              disabled={saving}
              onPress={() => {
                setSaving(true);
                void settings.save(piHostPreferencesSchema.parse({}), settings.revision).finally(() => setSaving(false));
              }}
            />
          </SettingsCard>
        </View>
      )}
      {settings.status === "ready" && (
        <PreferencesForm
          key={settings.revision}
          state={settings}
          defaultDir={defaultDir}
          theme={theme}
          saving={saving}
          save={async (values, revision) => {
            setSaving(true);
            try { await settings.save(values, revision); }
            finally { setSaving(false); }
          }}
        />
      )}
    </ScrollView>
  );
}

export default {
  id: "pi-settings-settings",
  title: "Pi 设置插件",
  icon: "Settings2",
  Component: PiPluginPreferences,
} satisfies PluginSettingsScreenContribution;
