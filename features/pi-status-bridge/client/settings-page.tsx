import { useRef } from "react";
import { Text, View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import {
  SettingsActionBar,
  SettingsStateGate,
  useDraftSettings,
  type DraftParseResult,
} from "../../../kit/client";
import { preferences, preferencesSchema, type Preferences } from "../shared/settings";

interface ActionDraft {
  id: number;
  key: string;
  command: string;
}

interface StatusBridgeDraft {
  hiddenKeys: string;
  pinnedKeys: string;
  actions: ActionDraft[];
}

function toDraft(values: Preferences): StatusBridgeDraft {
  return {
    hiddenKeys: values.hiddenKeys.join(", "),
    pinnedKeys: values.pinnedKeys.join(", "),
    actions: values.actions.map((action, index) => ({ id: index, key: action.key, command: action.command })),
  };
}

function parseKeyList(text: string): string[] {
  return text.split(/[,，\n]/).map((key) => key.trim()).filter(Boolean);
}

function parseDraft(draft: StatusBridgeDraft): DraftParseResult<Preferences> {
  const parsed = preferencesSchema.safeParse({
    hiddenKeys: parseKeyList(draft.hiddenKeys),
    pinnedKeys: parseKeyList(draft.pinnedKeys),
    actions: draft.actions.map(({ key, command }) => ({ key: key.trim(), command: command.trim() })),
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  const message = parsed.error.issues.map((issue) => issue.message).filter(Boolean).join("；");
  return { ok: false, error: message || "状态桥接配置格式无效，请检查输入项。" };
}

function sameDraft(left: StatusBridgeDraft, right: StatusBridgeDraft): boolean {
  return (
    left.hiddenKeys === right.hiddenKeys &&
    left.pinnedKeys === right.pinnedKeys &&
    left.actions.length === right.actions.length &&
    left.actions.every((action, index) => {
      const other = right.actions[index];
      return other !== undefined && action.key === other.key && action.command === other.command;
    })
  );
}

export function StatusBridgeSettings({ theme, layout }: PluginSurfaceProps) {
  const nextActionIdRef = useRef(1);
  const controller = useDraftSettings(preferences, {
    toDraft,
    parseDraft,
    isEqual: sameDraft,
    savedMessage: "配置已保存，将通过状态订阅实时推送生效。",
  });
  const disabled = controller.busy || controller.stale;
  const hint = { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 };

  function addAction() {
    controller.setDraft((current) => {
      if (current.actions.length >= 128) return current;
      const maxId = current.actions.reduce((max, item) => Math.max(max, item.id), -1);
      const id = Math.max(nextActionIdRef.current, maxId + 1);
      nextActionIdRef.current = id + 1;
      return { ...current, actions: [...current.actions, { id, key: "", command: "" }] };
    });
  }

  function updateAction(id: number, patch: Partial<Pick<ActionDraft, "key" | "command">>) {
    controller.setDraft((current) => ({
      ...current,
      actions: current.actions.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
  }

  function removeAction(id: number) {
    controller.setDraft((current) => ({
      ...current,
      actions: current.actions.filter((item) => item.id !== id),
    }));
  }

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <Text style={hint}>
        每个 Pi 会话默认只显示一个「Pi 状态」胶囊，入口显示数量和桥接异常。点击后逐项查看全文、复制或执行已配置的展开命令。需要随时查看的 key 可设为单独常驻。设置保存后实时生效，无需重载插件；功能开关仍需整体重载 Zeonest。
      </Text>

      <SettingsSection title="自动接入">
        <SettingsCard>
          <SettingsRow
            label="会话 hook 注入预加载观察器"
            hint="开启功能并整体重载 Zeonest 后，在新打开的交互式 Pi 会话中自动接入。无需包装器、额外 Pi 扩展或修改 provider 启动命令。宿主使用 Node.js 22+；原有 NODE_OPTIONS 会保留。"
          />
          <SettingsRow
            label="已有会话需空闲后手动重新打开"
            hint="运行中的进程不会补注入。每次重载插件后，请在 agent 空闲时手动重新打开会话，或新建 Pi agent。不会自动中断轮次，也不会从历史恢复状态。"
          />
          <SettingsRow
            label="汇总入口不拼接状态正文"
            hint="条目按首次出现的顺序原位更新，保留换行。弹层沿用 Paseo 原生背景和滚动；单独常驻胶囊的可见宽度由 Paseo 布局决定。"
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取显示与命令设置…"
        errorLabel="无法读取状态桥接配置"
        invalidResetLabel="显式恢复默认显示与空命令映射"
      >
        {(draft) => (
          <>
            <SettingsSection title="显示">
              <SettingsCard>
                <SettingsInput
                  key={`hiddenKeys:${controller.epoch}`}
                  label="隐藏的状态 key"
                  hint="用逗号分隔，精确匹配；不影响 Pi 本身。可在 Pi 状态弹层的条目标题查看 key。"
                  initialValue={draft.hiddenKeys}
                  onChangeText={(hiddenKeys) => controller.patchDraft({ hiddenKeys })}
                  disabled={disabled}
                />
                <SettingsInput
                  key={`pinnedKeys:${controller.epoch}`}
                  label="单独常驻的状态 key"
                  hint="用逗号分隔；这些状态单独显示正文胶囊，其余收进 Pi 状态汇总。对本宿主所有 Pi 会话生效，同时隐藏时以隐藏为准。"
                  initialValue={draft.pinnedKeys}
                  onChangeText={(pinnedKeys) => controller.patchDraft({ pinnedKeys })}
                  disabled={disabled}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title="Pi 展开命令">
              <SettingsCard>
                <SettingsRow
                  label="只映射可信插件提供的 /命令"
                  hint="例如状态 key my-status 对应 /my-status details。参数固定，不从状态文本插值，也不通过 shell 执行。不要映射提示词模板或技能；命令本身可能修改会话或调用模型。Pi 的终端自定义组件无法桥接。"
                />
              </SettingsCard>
              {draft.actions.map((action, index) => (
                <SettingsCard key={`${controller.epoch}:${action.id}`}>
                  <SettingsInput
                    label={`状态 key ${index + 1}`}
                    initialValue={action.key}
                    disabled={disabled}
                    onChangeText={(key) => updateAction(action.id, { key })}
                  />
                  <SettingsInput
                    label={`展开命令 ${index + 1}`}
                    placeholder="/my-status details"
                    initialValue={action.command}
                    disabled={disabled}
                    onChangeText={(command) => updateAction(action.id, { command })}
                  />
                  <SettingsAction
                    label={`删除映射 ${index + 1}`}
                    actionLabel="删除"
                    disabled={disabled}
                    onPress={() => removeAction(action.id)}
                  />
                </SettingsCard>
              ))}
              <SettingsCard>
                <SettingsAction
                  label="新增展开映射"
                  actionLabel="添加"
                  disabled={disabled || draft.actions.length >= 128}
                  onPress={addAction}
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
        hint="设置保存后实时推送生效，无需重载插件。"
      />

      <Text style={hint}>
        状态仅保存在插件进程内存，经本机带会话令牌的回环 HTTP 通道转发，再由 Paseo 订阅与 RPC 交给已授权客户端；不写入聊天历史，不向外部服务发送。最多 128 项、单项 65,536 字符，超限会明确告警；全文不静默截断。观察器仅从本功能 bundle 自动写入宿主私有目录，不安装依赖，不修改 daemon 配置。
      </Text>
    </View>
  );
}
