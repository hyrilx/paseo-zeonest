import { Text, View } from "react-native";
import type { PluginSettingsScreenContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { SettingsActionBar, SettingsStateGate, useDraftSettings } from "../../../kit/client";
import {
  categoryOptions,
  instantWindowOptions,
  instantWindowSchema,
  missingValueOptions,
  preferences,
} from "../shared/settings";

export function SessionStatsSettings({ theme, layout }: PluginSurfaceProps) {
  const controller = useDraftSettings(preferences, {
    savedMessage: "已保存，立即生效。",
  });
  const disabled = controller.busy || controller.stale;

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
        显示偏好保存后立即同步到当前宿主的胶囊、聊天底部状态条、巡检浮层与侧栏「总览 / 时间轴 / 上下文」面板，无需重载插件；功能启停开关仍需整体重载 Zeonest。
      </Text>

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取会话洞察配置…"
        errorLabel="无法读取会话洞察配置"
        invalidResetLabel="恢复默认显示类别与采样窗口"
      >
        {(draft) => (
          <>
            <SettingsSection title="胶囊与实时状态">
              <SettingsCard>
                <SettingsRow
                  label="输入框胶囊固定为纯图标"
                  hint="胶囊全阶段保持恒定宽度不推挤后续胶囊，仅以图标与语义色区分运行阶段与健康预警；悬停可看实时速览，点击展开精简巡检与跳板浮层。"
                />
                <SettingsSwitch
                  label="聊天底部实时状态条"
                  hint="对话运行期间在聊天底部展示单行实时速度与阶段（如输出速度、首字等待、工具执行、等待授权），空闲自动隐藏，点击直达侧栏详情。"
                  value={draft.showLiveFooter}
                  disabled={disabled}
                  onValueChange={(showLiveFooter) => controller.patchDraft({ showLiveFooter })}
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

            <SettingsSection title="浮层与总览指标类别">
              <SettingsCard>
                <SettingsSwitch
                  label="轮数与步数"
                  value={draft.showCounts}
                  disabled={disabled}
                  onValueChange={(showCounts) => controller.patchDraft({ showCounts })}
                />
                {categoryOptions.map(({ id, label }) => (
                  <SettingsSwitch
                    key={id}
                    label={label}
                    value={draft.visibleCategories.includes(id)}
                    disabled={disabled}
                    onValueChange={(visible) =>
                      controller.setDraft((current) => ({
                        ...current,
                        visibleCategories: categoryOptions
                          .filter((cat) => (cat.id === id ? visible : current.visibleCategories.includes(cat.id)))
                          .map((cat) => cat.id),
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
            label="四维正交分类与重点提炼"
            hint="将会话指标划分为「速度与耗时」「上下文与记忆」「用量与缓存」「工具与执行」四大正交类别，自动高亮速度退化、上下文触顶余量、缓存失温与工具连续失败打转。"
          />
          <SettingsRow
            label="速度校准、互斥时间与并发节省"
            hint="流式测速剔除首块与超过 2.5 秒的静默死区，无工具纯文本轮次自动在线校准；总活跃墙钟按「权限等待 > 工具执行 > 模型」互斥归因，并发重叠节省时长严格剔除授权等待。"
          />
          <SettingsRow
            label="执行时间轴与上下文演变投影"
            hint="侧栏「时间轴」将动作映射至 9 条语义轴并支持点击定位 6 维检查器；「上下文」基于官方 SDK 还原 7 类组成、按轮/按步增减趋势、变化原因与分组/DNA 上下文浏览器。"
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="数据持久化与边界">
        <SettingsCard>
          <SettingsRow
            label="服务端持续采集与跨重载留存"
            hint="由 daemon 侧采集并持久化至 $PASEO_HOME/zeonest/session-stats/stats.sqlite（SQLite WAL）。Agent 重载、插件重载、刷新页面或后台运行均保留历史实测指标，会话回退（rewind）自动扣减撤回轮次。"
          />
          <SettingsRow
            label="零正文落盘、按需只读投影与零重启干扰"
            hint="SQLite 账本仅存纯数值与工具名（原生指标经白名单清洗），绝不保存聊天正文、工具参数或路径命令；时间轴与上下文正文仅在打开对应面板时经官方 SDK 按需读取。不注册 agent.open.before，不重启活跃 Agent，不读供应商私有日志或访问外网。"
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
