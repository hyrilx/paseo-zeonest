import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsInput, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import {
  SettingsActionBar,
  SettingsStateGate,
  useDraftSettings,
  type DraftParseResult,
} from "../../../kit/client";
import { preferences, preferencesSchema, type Preferences } from "../shared/settings";

function toDraft(values: Preferences): Preferences {
  return { antigravityDataDir: values.antigravityDataDir };
}

function parseDraft(draft: Preferences): DraftParseResult<Preferences> {
  const parsed = preferencesSchema.safeParse({
    antigravityDataDir: draft.antigravityDataDir.trim(),
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  const message = parsed.error.issues.map((issue) => issue.message).filter(Boolean).join("；");
  return { ok: false, error: message || "Antigravity 数据目录格式无效，请检查输入。" };
}

function AskUserQuestionSettingsContent({ theme, layout }: PluginSurfaceProps) {
  const controller = useDraftSettings(preferences, {
    toDraft,
    parseDraft,
    savedMessage: "配置已保存，立即生效。",
  });
  const disabled = controller.busy || controller.stale;

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
        在聊天时间线展开回看 Pi（rpiv、pi-goal-x）与 Antigravity（ask_question）的完整题目、候选选项与已选答案。此页配置保存后立即生效，无需重载插件；功能开关启停仍需整体重载 Zeonest。
      </Text>

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取问答选项回顾配置…"
        errorLabel="无法读取问答选项回顾配置"
        invalidResetLabel="恢复默认配置"
      >
        {(draft) => (
          <SettingsSection title="Antigravity 本地日志">
            <SettingsCard>
              <SettingsInput
                key={`antigravityDataDir:${controller.epoch}`}
                label="Antigravity 数据目录（可选）"
                placeholder="留空自动探测（~/.gemini/antigravity-cli）"
                hint="留空时优先读取宿主机 ANTIGRAVITY_HOME 环境变量，其次默认 ~/.gemini/antigravity-cli。若使用自定义 --app-data-dir 或 --gemini-dir 启动 agy，可填写绝对路径（支持以 ~/ 开头）；保存后下次展开或点击「重试读取答案」立即生效。"
                initialValue={draft.antigravityDataDir}
                onChangeText={(antigravityDataDir) => controller.patchDraft({ antigravityDataDir })}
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
        hint="保存后立即生效，无需重载插件。"
      />

      <SettingsSection title="工作方式与数据边界">
        <SettingsCard>
          <SettingsRow
            label="三源兼容"
            hint="支持 Pi 扩展 rpiv（ask_user_question）、pi-goal-x（goal_question / goal_questionnaire）与 Antigravity 原生 ask_question。提问进行中以及宿主标记失败或取消的记录保留原生展示。"
          />
          <SettingsRow
            label="按需只读恢复"
            hint="仅在展开缺少详情的记录时向本机发起只读恢复（Pi 读取宿主提供的 JSONL 活跃分支，Antigravity 读取当前会话 transcript_full.jsonl），单文件上限 32 MiB；不写入磁盘、不读取凭据或联网。"
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}

export function AskUserQuestionSettings(props: PluginSurfaceProps) {
  return <AskUserQuestionSettingsContent key={props.host.id} {...props} />;
}

export default {
  id: "ask-user-question-settings",
  title: "问答选项回顾",
  icon: "MessageCircleQuestion",
  Component: AskUserQuestionSettings,
} satisfies PluginSettingsScreenContribution;
