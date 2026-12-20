import { Text, View } from "react-native";
import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { SettingsActionBar, SettingsStateGate, useDraftSettings } from "../../../kit/client";
import {
  idleDisplayOptions,
  instantWindowOptions,
  instantWindowSchema,
  missingValueOptions,
  preferences,
  sectionOptions,
} from "../shared/settings";

export function SessionStatsSettings({ theme, layout }: PluginSurfaceProps) {
  const controller = useDraftSettings(preferences, {
    savedMessage: "已保存，立即生效。",
  });
  const disabled = controller.busy || controller.stale;

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
        显示偏好保存后立即同步到当前宿主的胶囊、浮层与侧栏面板，无需重载插件；功能启停开关仍需整体重载 Zeonest。
      </Text>

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取会话洞察配置…"
        errorLabel="无法读取会话洞察配置"
        invalidResetLabel="恢复默认显示与采样窗口"
      >
        {(draft) => (
          <>
            <SettingsSection title="胶囊外显">
              <SettingsCard>
                <SettingsSelect
                  label="空闲时显示"
                  hint="默认仅显示极简图标（悬停可看速览），释放输入框上方空间。"
                  value={draft.idleDisplay}
                  options={idleDisplayOptions}
                  disabled={disabled}
                  onValueChange={(idleDisplay) => controller.patchDraft({ idleDisplay })}
                />
                <SettingsSwitch
                  label="运行态显示阶段"
                  hint="在等待首字、执行工具或等待授权时外显紧凑状态（流式输出时始终显示实时速度）。"
                  value={draft.showPhaseInPill}
                  disabled={disabled}
                  onValueChange={(showPhaseInPill) => controller.patchDraft({ showPhaseInPill })}
                />
                <SettingsSelect
                  label="实时速度采样窗口"
                  hint="短窗口响应更快，长窗口更平滑；只影响实时速度，不改变会话均值。"
                  value={String(draft.instantWindowSeconds)}
                  options={instantWindowOptions}
                  disabled={disabled}
                  onValueChange={(seconds) => {
                    const parsed = instantWindowSchema.safeParse(Number(seconds));
                    if (parsed.success) controller.patchDraft({ instantWindowSeconds: parsed.data });
                  }}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title="浮层与面板显示">
              <SettingsCard>
                <SettingsSwitch
                  label="轮数与步数"
                  value={draft.showCounts}
                  disabled={disabled}
                  onValueChange={(showCounts) => controller.patchDraft({ showCounts })}
                />
                {sectionOptions.map(({ id, label }) => (
                  <SettingsSwitch
                    key={id}
                    label={label}
                    value={draft.visibleSections.includes(id)}
                    disabled={disabled}
                    onValueChange={(visible) =>
                      controller.setDraft((current) => ({
                        ...current,
                        visibleSections: sectionOptions
                          .filter((section) => (section.id === id ? visible : current.visibleSections.includes(section.id)))
                          .map((section) => section.id),
                      }))}
                  />
                ))}
                <SettingsSelect
                  label="没有样本的指标"
                  value={draft.missingValues}
                  options={missingValueOptions}
                  disabled={disabled}
                  onValueChange={(missingValues) => controller.patchDraft({ missingValues })}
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

      <SettingsSection title="统计口径">
        <SettingsCard>
          <SettingsRow
            label="速度与在线校准（精确 / 已校准 / 估算）"
            hint="提供方原生上报速度时优先展示精确值；流式测速剔除首块并过滤超过 2.5 秒的静默死区，避免短段虚高与思考停顿失真。纯文本轮次存在精确产出时自动在线校准估算系数，且停顿时切为阶段状态而不伪造 0 tok/s。"
          />
          <SettingsRow
            label="互斥时间占比与工具明细"
            hint="总活跃墙钟按「权限等待 > 工具执行 > 模型」互斥归因，三项恒非负且之和等于观测墙钟；并行工具同时在工具明细中独立统计每项耗时、均值与失败次数。"
          />
          <SettingsRow
            label="上下文、缓存与健康预警"
            hint="直接融合提供方上报的上下文窗口占用、最近回复 Prompt 缓存命中率、费用与压缩次数，在高水位上下文、低缓存命中或连续工具失败时给出直观预警。"
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="数据持久化与边界">
        <SettingsCard>
          <SettingsRow
            label="服务端持续采集与跨重载留存"
            hint="由 daemon 侧采集并持久化至 $PASEO_HOME/zeonest/session-stats/stats.sqlite（SQLite WAL）。Agent 重载、插件重载、刷新页面或后台运行均不丢失历史实测指标，会话回退（rewind）自动扣减撤回轮次。"
          />
          <SettingsRow
            label="零正文落盘与零 Agent 重启干扰"
            hint="账本仅保存数值、工具名称与聚合结构，绝不保存聊天正文或工具参数；不注册 agent.open.before，插件重载不会触发已打开的 Agent 重启，亦不读取供应商本地会话文件或访问外网。"
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}

export default {
  id: "session-stats-settings",
  title: "会话洞察",
  icon: "Gauge",
  Component: SessionStatsSettings,
} satisfies PluginSettingsScreenContribution;
