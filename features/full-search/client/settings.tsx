import { useEffect, useState } from "react";
import { View } from "react-native";
import {
  useRpc,
  useSubscription,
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
  useToast,
} from "@getpaseo/plugin/client/ui";
import { SettingsActionBar, SettingsStateGate, useDraftSettings } from "../../../kit/client";
import { getIndexStatusRpc, indexStatusSubscription, triggerReindexRpc, type IndexStatus } from "../shared/contracts";
import {
  ALL_SEARCH_SCOPES,
  preferences,
  type ArchiveScope,
  type GroupByKey,
  type SearchScope,
  type SortKey,
  type StateRetention,
} from "../shared/settings";
import { formatShortDate } from "./format";

const archiveOptions: ReadonlyArray<{ label: string; value: ArchiveScope }> = [
  { label: "全部（活跃 + 已归档）", value: "all" },
  { label: "仅活跃对话", value: "active" },
  { label: "仅已归档对话", value: "archived" },
];

const sortOptions: ReadonlyArray<{ label: string; value: SortKey }> = [
  { label: "相关性优先", value: "relevance" },
  { label: "最近活跃时间", value: "lastActivity" },
  { label: "创建时间", value: "createdAt" },
  { label: "命中次数", value: "matchCount" },
  { label: "对话标题", value: "title" },
];

const groupOptions: ReadonlyArray<{ label: string; value: GroupByKey }> = [
  { label: "不分组", value: "none" },
  { label: "按 Workspace 分组", value: "workspace" },
  { label: "按项目分组", value: "project" },
  { label: "按 Git 分支分组", value: "branch" },
  { label: "按状态分组", value: "status" },
  { label: "按日期分组", value: "date" },
];

const retentionOptions: ReadonlyArray<{ label: string; value: StateRetention }> = [
  { label: "10 分钟内保持，超时自动新搜索（推荐）", value: "10m" },
  { label: "5 分钟内保持，超时自动新搜索", value: "5m" },
  { label: "30 分钟内保持，超时自动新搜索", value: "30m" },
  { label: "始终保持（手动点「新建搜索」重置）", value: "always" },
  { label: "每次进入都重置（保留最近搜索记录）", value: "reset" },
];

const toolCapOptions = [
  { label: "16 KB（更轻量）", value: "16384" },
  { label: "32 KB", value: "32768" },
  { label: "64 KB（推荐）", value: "65536" },
  { label: "128 KB", value: "131072" },
  { label: "256 KB（大输出）", value: "262144" },
] as const;

const snippetLimitOptions = [
  { label: "1 条（极简）", value: "1" },
  { label: "2 条（推荐）", value: "2" },
  { label: "3 条", value: "3" },
  { label: "5 条", value: "5" },
  { label: "10 条", value: "10" },
  { label: "15 条", value: "15" },
] as const;

const scopeSwitchItems: ReadonlyArray<{ key: SearchScope; label: string; hint: string }> = [
  { key: "meta", label: "元数据", hint: "标题、Workspace、项目、分支、目录、模型、状态与时间。" },
  { key: "user", label: "用户输入", hint: "用户在对话中发送的提问与图片文件名。" },
  { key: "assistant", label: "Agent 输出", hint: "Agent 回复正文、任务清单与系统提示。" },
  { key: "thinking", label: "思考过程", hint: "模型的推理思考内容（reasoning）。" },
  { key: "tool", label: "工具调用", hint: "命令、文件读写 Diff、检索结果与工具输出。" },
];

const EMPTY_SUB_INPUT = {} as const;

export function FullSearchSettings({ theme, layout }: PluginSurfaceProps) {
  const controller = useDraftSettings(preferences, {
    savedMessage: "完整搜索配置已保存，新开搜索或下次同步生效。",
  });
  const disabled = controller.busy || controller.stale;
  const fetchStatus = useRpc(getIndexStatusRpc);
  const triggerReindex = useRpc(triggerReindexRpc);
  const toast = useToast();

  const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [rebuilding, setRebuilding] = useState(false);

  useSubscription(indexStatusSubscription, EMPTY_SUB_INPUT, (status) => {
    setIndexStatus(status);
    setStatusError(null);
  });

  useEffect(() => {
    let active = true;
    void fetchStatus({})
      .then((status) => {
        if (active) {
          setIndexStatus((curr) => curr ?? status);
          setStatusError(null);
        }
      })
      .catch((error) => {
        if (active) {
          setStatusError(error instanceof Error ? error.message : String(error));
        }
      });
    return () => {
      active = false;
    };
  }, [fetchStatus]);

  async function handleReindex(mode: "incremental" | "full") {
    setRebuilding(true);
    try {
      const next = await triggerReindex({ mode });
      setIndexStatus(next);
      setStatusError(null);
      toast.show(mode === "full" ? "已开始全量重建搜索索引" : "已触发增量同步", { variant: "info" });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "无法触发索引刷新");
    } finally {
      setRebuilding(false);
    }
  }

  let indexHint = "正在读取索引状态…";
  if (indexStatus) {
    if (indexStatus.phase === "error" && indexStatus.error) {
      indexHint = `索引更新异常：${indexStatus.error}`;
    } else if (indexStatus.migrationProgress !== undefined) {
      indexHint = `正在后台升级索引结构（${Math.round(indexStatus.migrationProgress * 100)}%）· 共 ${indexStatus.totalConversations} 场对话，已存分片 ${indexStatus.totalChunks}`;
    } else {
      const syncSuffix = indexStatus.lastSyncedAt
        ? ` · 最近同步 ${formatShortDate(indexStatus.lastSyncedAt)}`
        : "";
      indexHint = `共 ${indexStatus.totalConversations} 场对话（已索引正文 ${indexStatus.indexedConversations}，归档 ${indexStatus.archivedConversations}，分片 ${indexStatus.totalChunks}）${syncSuffix}`;
    }
  } else if (statusError) {
    indexHint = `功能未启用或暂未连接（${statusError}）`;
  }

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取完整搜索配置…"
        errorLabel="无法读取完整搜索配置"
        invalidResetLabel="恢复默认完整搜索配置"
      >
        {(draft) => (
          <>
            <SettingsSection key={`scopes-${controller.epoch}`} title="默认检索范围">
              <SettingsCard>
                {scopeSwitchItems.map((item) => {
                  const checked = draft.defaultScopes.includes(item.key);
                  const isLastActive = checked && draft.defaultScopes.length === 1;
                  return (
                    <SettingsSwitch
                      key={item.key}
                      label={item.label}
                      hint={item.hint}
                      value={checked}
                      disabled={disabled || isLastActive}
                      onValueChange={(next) => {
                        const updated = next
                          ? ALL_SEARCH_SCOPES.filter((s) => draft.defaultScopes.includes(s) || s === item.key)
                          : draft.defaultScopes.filter((s) => s !== item.key);
                        if (updated.length > 0) {
                          controller.patchDraft({ defaultScopes: updated });
                        }
                      }}
                    />
                  );
                })}
              </SettingsCard>
            </SettingsSection>

            <SettingsSection key={`defaults-${controller.epoch}`} title="默认视图与排序">
              <SettingsCard>
                <SettingsSelect
                  label="默认归档范围"
                  hint="打开搜索工作台时默认覆盖的会话生命周期范围。"
                  value={draft.defaultArchiveScope}
                  options={archiveOptions}
                  disabled={disabled}
                  onValueChange={(defaultArchiveScope) => controller.patchDraft({ defaultArchiveScope })}
                />
                <SettingsSelect
                  label="默认排序方式"
                  value={draft.defaultSort}
                  options={sortOptions}
                  disabled={disabled}
                  onValueChange={(defaultSort) => controller.patchDraft({ defaultSort })}
                />
                <SettingsSelect
                  label="默认分组方式"
                  value={draft.defaultGroupBy}
                  options={groupOptions}
                  disabled={disabled}
                  onValueChange={(defaultGroupBy) => controller.patchDraft({ defaultGroupBy })}
                />
                <SettingsSelect
                  label="重入面板状态保持"
                  hint="在保活时间内切出查看对话再返回会原样保留搜索条件、滚动位置与「上次查看」标记；超时自动开启新搜索并提供一键「恢复上次」。"
                  value={draft.stateRetention}
                  options={retentionOptions}
                  disabled={disabled}
                  onValueChange={(stateRetention) => controller.patchDraft({ stateRetention })}
                />
                <SettingsSwitch
                  label="默认显示后台会话"
                  hint="开启后将在结果中包含系统后台辅助会话；关闭时仍可通过筛选器或 is:background 临时查看。"
                  value={draft.includeBackground}
                  disabled={disabled}
                  onValueChange={(includeBackground) => controller.patchDraft({ includeBackground })}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection key={`perf-${controller.epoch}`} title="性能与索引保护">
              <SettingsCard>
                <SettingsSelect
                  label="单条工具输出索引上限"
                  hint="对单次超长命令或文件读取输出进行截断保护，避免极端日志膨胀本地索引体积；修改后可手动全量重建生效。"
                  value={String(draft.maxToolOutputChars)}
                  options={toolCapOptions}
                  disabled={disabled}
                  onValueChange={(val) => controller.patchDraft({ maxToolOutputChars: Number(val) })}
                />
                <SettingsSelect
                  label="单卡片默认展示命中片段数"
                  hint="超出数量时可在结果卡片内按需点击展开查看其余命中。"
                  value={String(draft.maxSnippetMatches)}
                  options={snippetLimitOptions}
                  disabled={disabled}
                  onValueChange={(val) => controller.patchDraft({ maxSnippetMatches: Number(val) })}
                />
              </SettingsCard>
            </SettingsSection>
          </>
        )}
      </SettingsStateGate>

      <SettingsSection title="本地索引维护">
        <SettingsCard>
          <SettingsRow
            label="当前索引状态"
            hint={indexHint}
          />
          <SettingsAction
            label="增量同步索引"
            hint="仅同步新增或发生更新的对话，已归档且未变对话不会重复拉取。"
            actionLabel="增量同步"
            disabled={rebuilding || !indexStatus}
            onPress={() => {
              void handleReindex("incremental");
            }}
          />
          <SettingsAction
            label="全量重建索引"
            hint="清空已缓存正文分片并按最新截断上限重新拉取全部对话历史。"
            actionLabel="全量重建"
            disabled={rebuilding || !indexStatus}
            onPress={() => {
              void handleReindex("full");
            }}
          />
        </SettingsCard>
      </SettingsSection>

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
  id: "full-search-settings",
  title: "完整搜索",
  icon: "Search",
  Component: FullSearchSettings,
} satisfies PluginSettingsScreenContribution;
