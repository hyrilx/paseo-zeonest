import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsCard, SettingsRow, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import {
  deleteStrategyRpc,
  importStrategiesRpc,
  listStrategiesRpc,
  reorderStrategiesRpc,
  saveStrategyRpc,
  toggleStrategyRpc,
  type StrategiesStateOutput,
} from "../../shared/contracts";
import { getUsageIcon } from "../../shared/icons";
import { STRATEGY_PRESETS, type StrategyPreset } from "../../shared/presets";
import {
  slugifyStrategyId,
  toExportedStrategy,
  usageSourceIdForStrategy,
  type ExportedStrategy,
  type PublicUsageStrategy,
  type StrategyWriteInput,
} from "../../shared/schema";
import { ImportExportModal } from "./import-export-modal";
import { PresetPickerModal } from "./preset-picker-modal";
import { StrategyEditor } from "./strategy-editor";

interface EditorSession {
  draft: StrategyWriteInput;
  previousId?: string;
  hasSavedKey: boolean;
  savedKeyPreview: string;
  sampleJson?: string;
  sampleJson2?: string;
}

function hostFromUrl(endpoint: string): string {
  try {
    return new URL(endpoint).host || endpoint;
  } catch {
    return endpoint;
  }
}

function toEditableDraft(strategy: PublicUsageStrategy): StrategyWriteInput {
  const { hasApiKey: _has, apiKeyPreview: _preview, ...restReq } = strategy.request;
  return {
    id: strategy.id,
    name: strategy.name,
    icon: strategy.icon,
    enabled: strategy.enabled,
    refresh: strategy.refresh,
    planLabel: strategy.planLabel,
    accountLabel: strategy.accountLabel,
    keepExistingKey: strategy.request.hasApiKey,
    request: {
      ...restReq,
      apiKey: "",
    },
    windows: strategy.windows.map((win) => ({ ...win, reset: { ...win.reset } })),
    balances: strategy.balances.map((bal) => ({ ...bal, reset: { ...bal.reset } })),
    details: strategy.details.map((det) => ({ ...det })),
  };
}

export function CustomUsageMonitorSettings({ theme, layout }: PluginSurfaceProps) {
  const toast = useToast();
  const listStrategies = useRpc(listStrategiesRpc);
  const saveStrategy = useRpc(saveStrategyRpc);
  const deleteStrategy = useRpc(deleteStrategyRpc);
  const toggleStrategy = useRpc(toggleStrategyRpc);
  const reorderStrategies = useRpc(reorderStrategiesRpc);
  const importStrategies = useRpc(importStrategiesRpc);

  const [state, setState] = useState<StrategiesStateOutput | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [editor, setEditor] = useState<EditorSession | null>(null);
  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const [ioModalMode, setIoModalMode] = useState<"import" | "export" | null>(null);
  const [exportJson, setExportJson] = useState("");

  const refreshList = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const next = await listStrategies({});
      setState(next);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [listStrategies]);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  const strategies = state?.strategies ?? [];
  const registeredMap = new Map((state?.registered ?? []).map((item) => [item.id, item]));
  const existingIds = strategies.map((item) => item.id);

  function openNewFromPreset(preset: StrategyPreset) {
    const uniqueId = slugifyStrategyId(preset.template.id, existingIds);
    setEditor({
      draft: {
        ...preset.template,
        id: uniqueId,
        request: {
          ...preset.template.request,
          headers: preset.template.request.headers.map((h) => ({ ...h })),
          secondary: { ...preset.template.request.secondary },
        },
        windows: preset.template.windows.map((w) => ({ ...w, reset: { ...w.reset } })),
        balances: preset.template.balances.map((b) => ({ ...b, reset: { ...b.reset } })),
        details: preset.template.details.map((d) => ({ ...d })),
      },
      hasSavedKey: false,
      savedKeyPreview: "",
      sampleJson: preset.sampleJson,
      sampleJson2: preset.sampleJson2,
    });
  }

  function openEdit(strategy: PublicUsageStrategy) {
    setEditor({
      draft: toEditableDraft(strategy),
      previousId: strategy.id,
      hasSavedKey: strategy.request.hasApiKey,
      savedKeyPreview: strategy.request.apiKeyPreview,
    });
  }

  function openClone(strategy: PublicUsageStrategy) {
    const base = toEditableDraft(strategy);
    const nextId = slugifyStrategyId(`${strategy.id}-copy`, existingIds);
    setEditor({
      draft: {
        ...base,
        id: nextId,
        name: `${strategy.name} 副本`,
        keepExistingKey: false,
        request: { ...base.request, apiKey: "" },
      },
      hasSavedKey: false,
      savedKeyPreview: "",
    });
  }

  function openExportOne(strategy: PublicUsageStrategy) {
    setExportJson(JSON.stringify(toExportedStrategy(strategy), null, 2));
    setIoModalMode("export");
  }

  function openExportAll() {
    setExportJson(JSON.stringify({ strategies: strategies.map(toExportedStrategy) }, null, 2));
    setIoModalMode("export");
  }

  async function handleSave(draft: StrategyWriteInput, previousId?: string) {
    const next = await saveStrategy({ previousId, strategy: draft });
    setState(next);
    setEditor(null);
    toast.show(
      next.pendingReload
        ? "策略已保存；请重载 Zeonest 插件使新增/改名/图标生效。"
        : "策略已保存，将于下次用量刷新时立即生效。",
      { variant: "success" },
    );
  }

  async function handleToggle(id: string, enabled: boolean) {
    setBusyId(id);
    try {
      const next = await toggleStrategy({ id, enabled });
      setState(next);
      toast.show(enabled ? "已启用该策略" : "已停用该策略（已从用量面板隐藏）", { variant: "info" });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: string) {
    setBusyId(id);
    try {
      const next = await deleteStrategy({ id });
      setState(next);
      setConfirmDeleteId(null);
      toast.show("已删除策略", { variant: "info" });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId(null);
    }
  }

  async function handleMove(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= strategies.length) return;
    const ids = strategies.map((item) => item.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved!);
    setBusyId(moved!);
    try {
      const next = await reorderStrategies({ ids });
      setState(next);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId(null);
    }
  }

  async function handleImport(templates: ExportedStrategy[]) {
    const next = await importStrategies({ strategies: templates });
    setState(next);
    toast.show(`已导入 ${next.importedCount} 条策略模板，请补充 API Key 后重载插件生效。`, {
      variant: "success",
    });
  }

  if (editor) {
    return (
      <View style={{ backgroundColor: theme.colors.surface0 }}>
        <StrategyEditor
          initialDraft={editor.draft}
          previousId={editor.previousId}
          hasSavedKey={editor.hasSavedKey}
          savedKeyPreview={editor.savedKeyPreview}
          existingIds={existingIds}
          initialSampleJson={editor.sampleJson}
          initialSampleJson2={editor.sampleJson2}
          onCancel={() => setEditor(null)}
          onSave={handleSave}
          theme={theme}
          compact={layout.compact}
        />
      </View>
    );
  }

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
        配置自定义 HTTP 网关的接口地址、API Key、计算公式与重置算法，直接接入 Paseo 原生用量面板与侧边栏摘要。密钥仅保存在当前宿主本地权限受限文件（0600），不写入普通设置文档或日志。
      </Text>

      {/* Reload / Activation Status Banner */}
      {state?.pendingReload ? (
        <View
          style={{
            padding: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.statusWarning,
            backgroundColor: theme.colors.surface1,
            gap: 6,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="RefreshCw" size={14} color={theme.colors.statusWarning} />
            <Text style={{ fontSize: 13, fontWeight: "600", color: theme.colors.statusWarning }}>
              需要重载 Zeonest 插件以同步原生用量源
            </Text>
          </View>
          <Text style={{ fontSize: 12, lineHeight: 18, color: theme.colors.foregroundMuted }}>
            Paseo 仅在插件启动时读取用量源列表、名称、图标与刷新模式。请返回「功能集」点击顶部「重新加载」使以下变更生效：
          </Text>
          {state.pendingReasons.map((reason, idx) => (
            <Text key={idx} style={{ fontSize: 12, color: theme.colors.foreground }}>
              • {reason}
            </Text>
          ))}
        </View>
      ) : null}

      {state && !state.featureActive ? (
        <View
          style={{
            padding: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            gap: 4,
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: "600", color: theme.colors.foreground }}>
            当前子功能处于未启用状态（可提前配置与测试）
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 18, color: theme.colors.foregroundMuted }}>
            完成策略配置与连接测试后，返回「功能集」开启「自定义用量监控」并点击「重新加载」，各策略即会出现在 Paseo 原生用量面板中。
          </Text>
        </View>
      ) : null}

      {/* Top Actions */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <Pressable
          accessibilityRole="button"
          onPress={() => setPresetModalOpen(true)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 14,
            paddingVertical: 8,
            borderRadius: 8,
            backgroundColor: theme.colors.accent,
          }}
        >
          <Icon name="Sparkles" size={14} color={theme.colors.accentForeground} />
          <Text style={{ fontSize: 13, fontWeight: "600", color: theme.colors.accentForeground }}>
            从模板新建
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          onPress={() => openNewFromPreset(STRATEGY_PRESETS[STRATEGY_PRESETS.length - 1]!)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Icon name="Plus" size={14} color={theme.colors.foreground} />
          <Text style={{ fontSize: 13, color: theme.colors.foreground }}>空白新建</Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          onPress={() => setIoModalMode("import")}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Text style={{ fontSize: 13, color: theme.colors.foreground }}>导入 JSON</Text>
        </Pressable>

        {strategies.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={openExportAll}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
            }}
          >
            <Text style={{ fontSize: 13, color: theme.colors.foreground }}>导出全部</Text>
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="button"
          onPress={() => void refreshList()}
          style={{
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Text style={{ fontSize: 13, color: theme.colors.foregroundMuted }}>刷新</Text>
        </Pressable>
      </View>

      {/* Error / Loading / Empty / List */}
      {loading && !state ? (
        <SettingsCard>
          <SettingsRow label="正在读取用量监控策略…" />
        </SettingsCard>
      ) : loadError ? (
        <SettingsCard>
          <View style={{ padding: 14, gap: 10 }}>
            <Text style={{ fontSize: 13, fontWeight: "600", color: theme.colors.statusDanger }}>
              无法读取策略列表
            </Text>
            <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>{loadError}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void refreshList()}
              style={{
                alignSelf: "flex-start",
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text style={{ fontSize: 12, color: theme.colors.foreground }}>重试</Text>
            </Pressable>
          </View>
        </SettingsCard>
      ) : strategies.length === 0 ? (
        <SettingsSection title="快速开始">
          <SettingsCard>
            <View style={{ padding: 16, gap: 12 }}>
              <Text style={{ fontSize: 14, fontWeight: "600", color: theme.colors.foreground }}>
                尚未配置任何自定义用量监控策略
              </Text>
              <Text style={{ fontSize: 12, lineHeight: 19, color: theme.colors.foregroundMuted }}>
                点击下方常用网关模板即可一键预填接口、计算公式与重置规则，只需贴入 API Key 并测试即可接入 Paseo 原生用量面板：
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {STRATEGY_PRESETS.slice(0, 6).map((preset) => {
                  const iconDef = getUsageIcon(preset.template.icon);
                  return (
                    <Pressable
                      key={preset.id}
                      accessibilityRole="button"
                      onPress={() => openNewFromPreset(preset)}
                      style={({ pressed }) => ({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingHorizontal: 11,
                        paddingVertical: 7,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: pressed ? theme.colors.accent : theme.colors.border,
                        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface0,
                      })}
                    >
                      <Icon icon={{ svg: iconDef.svg }} size={14} color={theme.colors.foreground} />
                      <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foreground }}>
                        {preset.title}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </SettingsCard>
        </SettingsSection>
      ) : (
        <SettingsSection title={`已配置的监控策略（${strategies.length}）`}>
          <View style={{ gap: 10 }}>
            {strategies.map((strategy, index) => {
              const iconDef = getUsageIcon(strategy.icon);
              const registered = registeredMap.get(strategy.id);
              const needsReloadForThis =
                !registered ||
                registered.name !== strategy.name ||
                registered.icon !== strategy.icon ||
                registered.refresh !== strategy.refresh;
              const isBusy = busyId === strategy.id;
              const confirmingDelete = confirmDeleteId === strategy.id;

              const metricParts: string[] = [];
              if (strategy.windows.length > 0) metricParts.push(`${strategy.windows.length} 进度条`);
              if (strategy.balances.length > 0) metricParts.push(`${strategy.balances.length} 余额`);
              if (strategy.details.length > 0) metricParts.push(`${strategy.details.length} 明细`);

              return (
                <View
                  key={strategy.id}
                  style={{
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    padding: layout.compact ? 12 : 14,
                    gap: 10,
                    opacity: strategy.enabled ? 1 : 0.72,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <View
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 9,
                        backgroundColor: theme.colors.surface2,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Icon icon={{ svg: iconDef.svg }} size={17} color={theme.colors.foreground} />
                    </View>

                    <View style={{ flex: 1, gap: 2 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <Text
                          numberOfLines={1}
                          style={{ fontSize: 14, fontWeight: "600", color: theme.colors.foreground }}
                        >
                          {strategy.name}
                        </Text>
                        <View
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 1,
                            borderRadius: 5,
                            backgroundColor: theme.colors.surface2,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 10,
                              color: needsReloadForThis
                                ? theme.colors.statusWarning
                                : strategy.enabled && state?.featureActive
                                  ? theme.colors.statusSuccess
                                  : theme.colors.foregroundMuted,
                            }}
                          >
                            {needsReloadForThis
                              ? "待重载生效"
                              : !strategy.enabled
                                ? "已停用"
                                : state?.featureActive
                                  ? "已接入原生用量"
                                  : "就绪"}
                          </Text>
                        </View>
                        <View
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 1,
                            borderRadius: 5,
                            backgroundColor: theme.colors.surface2,
                          }}
                        >
                          <Text style={{ fontSize: 10, color: theme.colors.foregroundMuted }}>
                            {strategy.refresh === "manual" ? "手动刷新" : "自动刷新"}
                          </Text>
                        </View>
                      </View>
                      <Text numberOfLines={1} style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                        {usageSourceIdForStrategy(strategy.id)} · {hostFromUrl(strategy.request.endpoint)}
                      </Text>
                    </View>

                    <Switch
                      value={strategy.enabled}
                      disabled={isBusy}
                      onValueChange={(enabled) => void handleToggle(strategy.id, enabled)}
                    />
                  </View>

                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                    <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
                      密钥：{strategy.request.hasApiKey ? strategy.request.apiKeyPreview : strategy.request.authType === "none" ? "无需鉴权" : "未填写"}
                    </Text>
                    <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
                      指标：{metricParts.join(" · ") || "未配置"}
                    </Text>
                    {strategy.request.secondary.enabled ? (
                      <Text style={{ fontSize: 12, color: theme.colors.accent }}>双接口联合</Text>
                    ) : null}
                  </View>

                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 8,
                      borderTopWidth: 1,
                      borderTopColor: theme.colors.border,
                      paddingTop: 10,
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => openEdit(strategy)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 7,
                        backgroundColor: theme.colors.surface2,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foreground }}>
                        编辑与测试
                      </Text>
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      onPress={() => openClone(strategy)}
                      style={{ paddingHorizontal: 8, paddingVertical: 5 }}
                    >
                      <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>克隆</Text>
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      onPress={() => openExportOne(strategy)}
                      style={{ paddingHorizontal: 8, paddingVertical: 5 }}
                    >
                      <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>导出</Text>
                    </Pressable>

                    {index > 0 ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={isBusy}
                        onPress={() => void handleMove(index, -1)}
                        style={{ paddingHorizontal: 6, paddingVertical: 5 }}
                      >
                        <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>上移</Text>
                      </Pressable>
                    ) : null}

                    {index < strategies.length - 1 ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={isBusy}
                        onPress={() => void handleMove(index, 1)}
                        style={{ paddingHorizontal: 6, paddingVertical: 5 }}
                      >
                        <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>下移</Text>
                      </Pressable>
                    ) : null}

                    <View style={{ flex: 1 }} />

                    {confirmingDelete ? (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setConfirmDeleteId(null)}
                        >
                          <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>取消</Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          disabled={isBusy}
                          onPress={() => void handleDelete(strategy.id)}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 6,
                            backgroundColor: theme.colors.statusDanger,
                          }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: "600", color: theme.colors.accentForeground }}>
                            确认删除
                          </Text>
                        </Pressable>
                      </View>
                    ) : (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setConfirmDeleteId(strategy.id)}
                        style={{ paddingHorizontal: 6, paddingVertical: 5 }}
                      >
                        <Text style={{ fontSize: 12, color: theme.colors.statusDanger }}>删除</Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              );
            })}
          </View>
        </SettingsSection>
      )}

      {/* Storage & Sync Notes */}
      <SettingsSection title="生效机制与数据安全">
        <SettingsCard>
          <SettingsRow
            label="即时生效与需重载项"
            hint="修改网关接口地址、API Key、自定义请求头、计算公式、重置规则或单条策略的启停开关，保存后下次刷新用量立即生效。新增/删除策略、修改策略名称、图标或刷新模式后，需重载一次 Zeonest 插件同步原生用量源。"
          />
          <SettingsRow
            label="凭据存储位置"
            hint={
              state?.storePath
                ? `策略与 API Key 保存在宿主本地 ${state.storePath}（目录 0700、文件 0600），不写入 Paseo 公共设置，也不向日志输出明文密钥。`
                : "策略与 API Key 保存在当前宿主 PASEO_HOME/zeonest/custom-usage-monitor/strategies.json（0600 权限）。"
            }
          />
        </SettingsCard>
      </SettingsSection>

      <PresetPickerModal
        open={presetModalOpen}
        onOpenChange={setPresetModalOpen}
        onSelect={openNewFromPreset}
        theme={theme}
        compact={layout.compact}
      />

      <ImportExportModal
        mode={ioModalMode}
        exportJson={exportJson}
        onClose={() => setIoModalMode(null)}
        onImport={handleImport}
        theme={theme}
      />
    </View>
  );
}
