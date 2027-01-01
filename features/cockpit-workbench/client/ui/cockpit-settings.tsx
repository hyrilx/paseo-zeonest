import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  SettingsActionBar,
  SettingsStateGate,
  useDraftSettings,
  type DraftParseResult,
} from "../../../../kit/client";
import {
  clearSummariesRpc,
  listSettingsModelsRpc,
  secretSaveRpc,
  secretStatusRpc,
  testSummaryRpc,
} from "../../shared/contracts";
import {
  cockpitPreferences,
  normalizeHttpOrigin,
  type AiSummaryEngine,
  type AutoOpenBriefMode,
  type CockpitPreferences,
  type HttpProtocol,
  type PaseoModelMode,
  type SnoozePresetMinutes,
  type StaleInactiveDays,
} from "../../shared/settings";

interface CockpitDraft extends Omit<CockpitPreferences, "autoReadDelayMs" | "stuckMinutes" | "toolErrorLoopThreshold" | "aiDelaySeconds" | "httpTimeoutMs"> {
  autoReadDelaySecText: string;
  stuckMinutesText: string;
  toolErrorLoopText: string;
  aiDelaySecText: string;
  httpTimeoutSecText: string;
}

const AUTO_OPEN_BRIEF_OPTIONS: ReadonlyArray<{ label: string; value: AutoOpenBriefMode }> = [
  { label: "仅待决策或异常时自动展开（默认）", value: "urgent_only" },
  { label: "仅右侧抽屉未展开时自动展开（已展开保持现状）", value: "when_collapsed" },
  { label: "切换任意 Agent 时始终自动展开", value: "always" },
  { label: "纯手动按需打开", value: "manual" },
];

const SNOOZE_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "15 分钟", value: "15" },
  { label: "1 小时（默认）", value: "60" },
  { label: "4 小时", value: "240" },
];

const STALE_INACTIVE_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "关闭（全部留在空闲）", value: "0" },
  { label: "1 天未活跃", value: "1" },
  { label: "3 天未活跃", value: "3" },
  { label: "7 天未活跃（默认）", value: "7" },
  { label: "14 天未活跃", value: "14" },
  { label: "30 天未活跃", value: "30" },
];

const ENGINE_OPTIONS: ReadonlyArray<{ label: string; value: AiSummaryEngine }> = [
  { label: "Paseo 宿主模型（免独立 API Key）", value: "paseo" },
  { label: "自定义 HTTP 接口（OpenAI / Anthropic 兼容）", value: "http" },
];

const PASEO_MODEL_MODE_OPTIONS: ReadonlyArray<{ label: string; value: PaseoModelMode }> = [
  { label: "跟随当前对话模型（推荐）", value: "follow_agent" },
  { label: "指定固定模型", value: "fixed" },
];

const HTTP_PROTOCOL_OPTIONS: ReadonlyArray<{ label: string; value: HttpProtocol }> = [
  { label: "OpenAI 兼容（/chat/completions）", value: "openai" },
  { label: "Anthropic（/messages）", value: "anthropic" },
];

function toDraft(values: CockpitPreferences): CockpitDraft {
  return {
    autoMarkReadOnFocus: values.autoMarkReadOnFocus,
    autoReadDelaySecText: String(values.autoReadDelayMs / 1000),
    defaultSnoozeMinutes: values.defaultSnoozeMinutes,
    staleInactiveDays: values.staleInactiveDays,
    stuckMinutesText: String(values.stuckMinutes),
    toolErrorLoopText: String(values.toolErrorLoopThreshold),
    autoOpenBriefMode: values.autoOpenBriefMode,
    notifyOnPermission: values.notifyOnPermission,
    notifyOnErrorOrStuck: values.notifyOnErrorOrStuck,
    notifyOnFinish: values.notifyOnFinish,
    soundEnabled: values.soundEnabled,
    aiSummaryEnabled: values.aiSummaryEnabled,
    aiSummaryEngine: values.aiSummaryEngine,
    aiDelaySecText: String(values.aiDelaySeconds),
    paseoModelMode: values.paseoModelMode,
    paseoFixedModel: values.paseoFixedModel,
    httpProtocol: values.httpProtocol,
    httpBaseUrl: values.httpBaseUrl,
    httpModel: values.httpModel,
    httpTimeoutSecText: String(values.httpTimeoutMs / 1000),
  };
}

function parseDraft(draft: CockpitDraft): DraftParseResult<CockpitPreferences> {
  const autoReadSec = Number(draft.autoReadDelaySecText.trim());
  if (!Number.isFinite(autoReadSec) || autoReadSec < 0.5 || autoReadSec > 15) {
    return { ok: false, error: "自动已读延迟需在 0.5~15 秒之间。" };
  }
  const stuckMinutes = Number(draft.stuckMinutesText.trim());
  if (!Number.isInteger(stuckMinutes) || stuckMinutes < 2 || stuckMinutes > 60) {
    return { ok: false, error: "卡滞静默阈值需为 2~60 分钟的整数。" };
  }
  const toolErrorLoopThreshold = Number(draft.toolErrorLoopText.trim());
  if (!Number.isInteger(toolErrorLoopThreshold) || toolErrorLoopThreshold < 2 || toolErrorLoopThreshold > 10) {
    return { ok: false, error: "同工具连错告警阈值需为 2~10 的整数。" };
  }
  const aiDelaySeconds = Number(draft.aiDelaySecText.trim());
  if (!Number.isInteger(aiDelaySeconds) || aiDelaySeconds < 2 || aiDelaySeconds > 60) {
    return { ok: false, error: "AI 小结触发延迟需为 2~60 秒的整数。" };
  }
  const httpTimeoutSec = Number(draft.httpTimeoutSecText.trim());
  if (!Number.isFinite(httpTimeoutSec) || httpTimeoutSec < 3 || httpTimeoutSec > 60) {
    return { ok: false, error: "HTTP 超时需在 3~60 秒之间。" };
  }
  if (draft.aiSummaryEngine === "http" && draft.httpBaseUrl.trim()) {
    if (!normalizeHttpOrigin(draft.httpBaseUrl)) {
      return { ok: false, error: "HTTP Base URL 必须是有效的 http:// 或 https:// 地址。" };
    }
  }

  return {
    ok: true,
    data: {
      autoMarkReadOnFocus: draft.autoMarkReadOnFocus,
      autoReadDelayMs: Math.round(autoReadSec * 1000),
      defaultSnoozeMinutes: draft.defaultSnoozeMinutes,
      staleInactiveDays: draft.staleInactiveDays,
      stuckMinutes,
      toolErrorLoopThreshold,
      autoOpenBriefMode: draft.autoOpenBriefMode,
      notifyOnPermission: draft.notifyOnPermission,
      notifyOnErrorOrStuck: draft.notifyOnErrorOrStuck,
      notifyOnFinish: draft.notifyOnFinish,
      soundEnabled: draft.soundEnabled,
      aiSummaryEnabled: draft.aiSummaryEnabled,
      aiSummaryEngine: draft.aiSummaryEngine,
      aiDelaySeconds,
      paseoModelMode: draft.paseoModelMode,
      paseoFixedModel: draft.paseoFixedModel.trim(),
      httpProtocol: draft.httpProtocol,
      httpBaseUrl: draft.httpBaseUrl.trim(),
      httpModel: draft.httpModel.trim(),
      httpTimeoutMs: Math.round(httpTimeoutSec * 1000),
    },
  };
}

const styles = StyleSheet.create({
  root: {
    gap: 16,
  },
  input: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 7,
    minWidth: 140,
  },
  rowGap: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  btn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
  },
  banner: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 6,
  },
  modelChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 4,
  },
  chip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
  },
});

export function CockpitSettings(props: PluginSurfaceProps) {
  const { theme, layout } = props;
  const c = theme.colors;
  const fontSm = theme.fontSize?.sm ?? 12;
  const fontBase = theme.fontSize?.base ?? 13;
  const toast = useToast();

  const controller = useDraftSettings(cockpitPreferences, {
    toDraft,
    parseDraft,
  });

  const getSecretStatus = useRpc(secretStatusRpc);
  const saveSecret = useRpc(secretSaveRpc);
  const listModels = useRpc(listSettingsModelsRpc);
  const testSummary = useRpc(testSummaryRpc);
  const clearSummaries = useRpc(clearSummariesRpc);

  const [secretState, setSecretState] = useState<{
    hasApiKey: boolean;
    maskedPreview: string | null;
    boundProtocol: HttpProtocol | null;
    boundOrigin: string | null;
    originMismatch: boolean;
  } | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [apiKeyDraftScope, setApiKeyDraftScope] = useState<{
    protocol: HttpProtocol;
    origin: string | null;
  } | null>(null);
  const [secretBusy, setSecretBusy] = useState(false);
  const [secretError, setSecretError] = useState<string | null>(null);

  const [discoveredModels, setDiscoveredModels] = useState<Array<{ id: string; label: string }>>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [testRunning, setTestRunning] = useState(false);
  const [testResult, setTestResult] = useState<{
    progress: string;
    nextStep: string;
    suggestedReplies: string[];
    model: string;
    durationMs: number;
  } | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const draft = controller.draft;
  const currentDraftOrigin = draft ? normalizeHttpOrigin(draft.httpBaseUrl) : null;

  // Bind unsaved draft API key strictly to the (protocol, origin, epoch) it was typed for (P0-4)!
  useEffect(() => {
    if (!apiKeyInput) return;
    if (
      !draft ||
      !apiKeyDraftScope ||
      apiKeyDraftScope.protocol !== draft.httpProtocol ||
      apiKeyDraftScope.origin !== currentDraftOrigin
    ) {
      setApiKeyInput("");
      setApiKeyDraftScope(null);
    }
  }, [apiKeyInput, apiKeyDraftScope, draft?.httpProtocol, currentDraftOrigin, controller.epoch]);

  const handleApiKeyChange = (text: string) => {
    setApiKeyInput(text);
    if (text.trim() && draft) {
      setApiKeyDraftScope({
        protocol: draft.httpProtocol,
        origin: currentDraftOrigin,
      });
    } else {
      setApiKeyDraftScope(null);
    }
  };

  const refreshSecretStatus = useCallback(async () => {
    try {
      const res = await getSecretStatus({
        httpProtocol: draft?.httpProtocol,
        httpBaseUrl: draft?.httpBaseUrl,
      });
      setSecretState(res);
      setSecretError(null);
    } catch (err) {
      setSecretError(err instanceof Error ? err.message : String(err));
    }
  }, [getSecretStatus, draft?.httpProtocol, draft?.httpBaseUrl]);

  useEffect(() => {
    if (!draft) return;
    void refreshSecretStatus();
  }, [draft?.httpProtocol, draft?.httpBaseUrl, refreshSecretStatus]);

  const inputStyle = useMemo(
    () => [
      styles.input,
      {
        borderColor: c.border,
        backgroundColor: c.surface0,
        color: c.foreground,
        fontSize: fontBase,
      },
    ],
    [c, fontBase],
  );

  const handleSaveApiKey = async (confirmRebind = false) => {
    if (!draft || secretBusy) return;
    setSecretBusy(true);
    setSecretError(null);
    try {
      const res = await saveSecret({
        apiKey: confirmRebind ? null : apiKeyInput.trim() || null,
        httpProtocol: draft.httpProtocol,
        httpBaseUrl: draft.httpBaseUrl,
        confirmRebind,
      });
      setSecretState(res);
      if (!confirmRebind) {
        setApiKeyInput("");
        setApiKeyDraftScope(null);
      }
      toast.show(
        confirmRebind
          ? "已将密钥重新绑定至当前端点"
          : res.hasApiKey
            ? "已安全保存 API Key（0600 独立文件）"
            : "已清除保存的 API Key",
        { variant: "success" },
      );
    } catch (err) {
      setSecretError(err instanceof Error ? err.message : String(err));
    } finally {
      setSecretBusy(false);
    }
  };

  const handleDiscoverModels = async () => {
    if (!draft || modelsLoading) return;
    setModelsLoading(true);
    setTestError(null);
    try {
      const boundDraftKey =
        apiKeyInput.trim() &&
        apiKeyDraftScope &&
        apiKeyDraftScope.protocol === draft.httpProtocol &&
        apiKeyDraftScope.origin === currentDraftOrigin
          ? apiKeyInput.trim()
          : undefined;
      const res = await listModels({
        engine: draft.aiSummaryEngine,
        httpProtocol: draft.httpProtocol,
        httpBaseUrl: draft.httpBaseUrl,
        draftApiKey: boundDraftKey,
        draftApiKeyProtocol: boundDraftKey ? apiKeyDraftScope?.protocol : undefined,
        draftApiKeyOrigin: boundDraftKey ? (apiKeyDraftScope?.origin ?? undefined) : undefined,
      });
      setDiscoveredModels(res.models);
      toast.show(`已发现 ${res.models.length} 个可用模型`, { variant: "info" });
    } catch (err) {
      setTestError(err instanceof Error ? err.message : String(err));
    } finally {
      setModelsLoading(false);
    }
  };

  const handleTestSummary = async () => {
    if (!draft || testRunning) return;
    setTestRunning(true);
    setTestError(null);
    setTestResult(null);
    try {
      const boundDraftKey =
        apiKeyInput.trim() &&
        apiKeyDraftScope &&
        apiKeyDraftScope.protocol === draft.httpProtocol &&
        apiKeyDraftScope.origin === currentDraftOrigin
          ? apiKeyInput.trim()
          : undefined;
      const res = await testSummary({
        engine: draft.aiSummaryEngine,
        paseoFixedModel:
          draft.paseoModelMode === "fixed" ? draft.paseoFixedModel.trim() : undefined,
        httpProtocol: draft.httpProtocol,
        httpBaseUrl: draft.httpBaseUrl,
        httpModel: draft.httpModel,
        httpTimeoutMs: Math.round((Number(draft.httpTimeoutSecText) || 20) * 1000),
        draftApiKey: boundDraftKey,
        draftApiKeyProtocol: boundDraftKey ? apiKeyDraftScope?.protocol : undefined,
        draftApiKeyOrigin: boundDraftKey ? (apiKeyDraftScope?.origin ?? undefined) : undefined,
      });
      setTestResult(res);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestRunning(false);
    }
  };

  const handleClearSummaries = async () => {
    try {
      const res = await clearSummaries({});
      toast.show(`已清理 ${res.cleared} 条已生成的 AI 小结`, { variant: "info" });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <SettingsStateGate
      controller={controller}
      loadingLabel="正在读取驾驶舱配置…"
      errorLabel="无法读取驾驶舱配置"
    >
      {(currentDraft) => (
        <View style={styles.root}>
          {/* Section 1: Triage & Explorer Linkage */}
          <SettingsSection title="分诊、未读与右栏联动">
            <SettingsCard>
              <SettingsSelect
                label="右侧决策简报联动策略"
                hint="点击驾驶舱左栏 Agent 时，如何处理工作区右侧 Explorer 简报抽屉"
                value={currentDraft.autoOpenBriefMode}
                options={AUTO_OPEN_BRIEF_OPTIONS}
                onValueChange={(value) =>
                  controller.patchDraft({ autoOpenBriefMode: value })
                }
              />
              <SettingsSwitch
                label="聚焦停留自动标已读"
                hint="仅在驾驶舱左栏激活或右侧简报可见时生效；切回默认侧栏自动暂停"
                value={currentDraft.autoMarkReadOnFocus}
                onValueChange={(value) =>
                  controller.patchDraft({ autoMarkReadOnFocus: value })
                }
              />
              <SettingsRow label="自动已读停留延迟（秒）" hint="范围 0.5 ~ 15 秒，默认 2 秒">
                <TextInput
                  key={`auto-read-${controller.epoch}`}
                  value={currentDraft.autoReadDelaySecText}
                  onChangeText={(text) =>
                    controller.patchDraft({ autoReadDelaySecText: text })
                  }
                  keyboardType="numeric"
                  style={inputStyle}
                />
              </SettingsRow>
              <SettingsSelect
                label="默认稍后处理时长"
                value={String(currentDraft.defaultSnoozeMinutes)}
                options={SNOOZE_OPTIONS}
                onValueChange={(value) => {
                  const num = Number(value) as SnoozePresetMinutes;
                  controller.patchDraft({ defaultSnoozeMinutes: num });
                }}
              />
              <SettingsSelect
                label="长期未活跃归入「沉睡」桶"
                hint="空闲且未置顶的会话超过设定天数无活跃时自动收口到默认折叠的「沉睡」分类"
                value={String(currentDraft.staleInactiveDays)}
                options={STALE_INACTIVE_OPTIONS}
                onValueChange={(value) => {
                  const num = Number(value) as StaleInactiveDays;
                  controller.patchDraft({ staleInactiveDays: num });
                }}
              />
              <SettingsRow label="静默卡滞告警阈值（分钟）" hint="运行中无输出超过此时长标为疑似卡滞（等待权限期间暂停计时），范围 2~60">
                <TextInput
                  key={`stuck-min-${controller.epoch}`}
                  value={currentDraft.stuckMinutesText}
                  onChangeText={(text) =>
                    controller.patchDraft({ stuckMinutesText: text })
                  }
                  keyboardType="numeric"
                  style={inputStyle}
                />
              </SettingsRow>
              <SettingsRow label="同工具连续失败告警（次）" hint="按不同 callId 终态失败计数，范围 2~10">
                <TextInput
                  key={`tool-err-${controller.epoch}`}
                  value={currentDraft.toolErrorLoopText}
                  onChangeText={(text) =>
                    controller.patchDraft({ toolErrorLoopText: text })
                  }
                  keyboardType="numeric"
                  style={inputStyle}
                />
              </SettingsRow>
            </SettingsCard>
          </SettingsSection>

          {/* Section 2: Notifications & Audio */}
          <SettingsSection title="外部感知与提醒">
            <SettingsCard>
              <SettingsSwitch
                label="待审批权限桌面通知"
                hint="Agent 产生权限/提问/计划请求时推送通知"
                value={currentDraft.notifyOnPermission}
                onValueChange={(value) =>
                  controller.patchDraft({ notifyOnPermission: value })
                }
              />
              <SettingsSwitch
                label="报错与疑似卡滞桌面通知"
                hint="本轮失败或触发卡滞/连错检测时推送通知"
                value={currentDraft.notifyOnErrorOrStuck}
                onValueChange={(value) =>
                  controller.patchDraft({ notifyOnErrorOrStuck: value })
                }
              />
              <SettingsSwitch
                label="顶层轮次完成桌面通知"
                hint="默认关闭，避免高频任务造成通知干扰"
                value={currentDraft.notifyOnFinish}
                onValueChange={(value) =>
                  controller.patchDraft({ notifyOnFinish: value })
                }
              />
              <SettingsSwitch
                label="轻柔提示音"
                hint="默认关闭；开启后在待决策、告警或完成事件播放柔和提示音"
                value={currentDraft.soundEnabled}
                onValueChange={(value) =>
                  controller.patchDraft({ soundEnabled: value })
                }
              />
            </SettingsCard>
          </SettingsSection>

          {/* Section 3: Optional AI Summary */}
          <SettingsSection title="可选 AI 每轮一句话小结">
            <SettingsCard>
              <SettingsSwitch
                label="开启每轮自动 AI 小结"
                hint="默认关闭；开启后仅在顶层非后台会话完成轮次延迟后生成一句话进展与快捷回复建议"
                value={currentDraft.aiSummaryEnabled}
                onValueChange={(value) =>
                  controller.patchDraft({ aiSummaryEnabled: value })
                }
              />
              <SettingsSelect
                label="AI 摘要引擎"
                value={currentDraft.aiSummaryEngine}
                options={ENGINE_OPTIONS}
                onValueChange={(value) =>
                  controller.patchDraft({ aiSummaryEngine: value })
                }
              />
              <SettingsRow label="轮次结束后延迟触发（秒）" hint="范围 2~60 秒，默认 6 秒；新轮次开始自动取消">
                <TextInput
                  key={`ai-delay-${controller.epoch}`}
                  value={currentDraft.aiDelaySecText}
                  onChangeText={(text) =>
                    controller.patchDraft({ aiDelaySecText: text })
                  }
                  keyboardType="numeric"
                  style={inputStyle}
                />
              </SettingsRow>

              {currentDraft.aiSummaryEngine === "paseo" ? (
                <>
                  <SettingsSelect
                    label="Paseo 模型选择"
                    value={currentDraft.paseoModelMode}
                    options={PASEO_MODEL_MODE_OPTIONS}
                    onValueChange={(value) =>
                      controller.patchDraft({ paseoModelMode: value })
                    }
                  />
                  {currentDraft.paseoModelMode === "fixed" ? (
                    <SettingsRow label="固定模型（provider/model）" hint="例如 pi/google-ai-ultra/gemini-4-neon">
                      <TextInput
                        key={`paseo-model-${controller.epoch}`}
                        value={currentDraft.paseoFixedModel}
                        onChangeText={(text) =>
                          controller.patchDraft({ paseoFixedModel: text })
                        }
                        placeholder="provider/model"
                        placeholderTextColor={c.foregroundMuted}
                        style={[inputStyle, { minWidth: layout.compact ? 180 : 260 }]}
                      />
                    </SettingsRow>
                  ) : null}
                </>
              ) : (
                <>
                  <SettingsSelect
                    label="HTTP 协议格式"
                    value={currentDraft.httpProtocol}
                    options={HTTP_PROTOCOL_OPTIONS}
                    onValueChange={(value) =>
                      controller.patchDraft({ httpProtocol: value })
                    }
                  />
                  <SettingsRow label="HTTP Base URL" hint="仅支持 http:// 或 https://，禁止跨源重定向">
                    <TextInput
                      key={`http-url-${controller.epoch}`}
                      value={currentDraft.httpBaseUrl}
                      onChangeText={(text) =>
                        controller.patchDraft({ httpBaseUrl: text })
                      }
                      placeholder="https://api.openai.com/v1"
                      placeholderTextColor={c.foregroundMuted}
                      style={[inputStyle, { minWidth: layout.compact ? 180 : 260 }]}
                    />
                  </SettingsRow>
                  <SettingsRow label="HTTP 模型名" hint="例如 gpt-4o-mini / claude-3-5-haiku">
                    <TextInput
                      key={`http-model-${controller.epoch}`}
                      value={currentDraft.httpModel}
                      onChangeText={(text) =>
                        controller.patchDraft({ httpModel: text })
                      }
                      placeholder="模型 ID"
                      placeholderTextColor={c.foregroundMuted}
                      style={[inputStyle, { minWidth: layout.compact ? 180 : 260 }]}
                    />
                  </SettingsRow>
                  <SettingsRow label="请求超时（秒）" hint="范围 3~60 秒">
                    <TextInput
                      key={`http-timeout-${controller.epoch}`}
                      value={currentDraft.httpTimeoutSecText}
                      onChangeText={(text) =>
                        controller.patchDraft({ httpTimeoutSecText: text })
                      }
                      keyboardType="numeric"
                      style={inputStyle}
                    />
                  </SettingsRow>
                </>
              )}

              <SettingsAction
                label="清空已生成的 AI 小结"
                hint="立即清除本地账本中缓存的 AI 小结（保留未读、置顶与流程标签）"
                actionLabel="清空小结"
                onPress={() => void handleClearSummaries()}
              />
            </SettingsCard>
          </SettingsSection>

          <SettingsActionBar
            controller={controller}
            theme={theme}
            layout={layout}
            hint="保存后立即生效，无需重载插件。"
          />

          {/* Section 4: Independent Protected API Key & Live Test (decoupled from ordinary settings draft) */}
          <SettingsSection title="HTTP 独立密钥与模型试跑">
            <SettingsCard>
              {currentDraft.aiSummaryEngine === "http" ? (
                <View style={{ padding: 12, gap: 10 }}>
                  <Text style={{ color: c.foregroundMuted, fontSize: fontSm }}>
                    API Key 独立保存在宿主 0600 权限文件并绑定当前协议与源站 Origin，不写入普通设置 JSON。
                  </Text>
                  <Text style={{ color: c.foreground, fontSize: fontSm }}>
                    当前状态：
                    {secretState?.hasApiKey
                      ? `已保存（${secretState.maskedPreview}，绑定 ${secretState.boundProtocol} · ${secretState.boundOrigin}）`
                      : "未保存密钥（本地免密服务如 Ollama 可留空）"}
                  </Text>

                  {secretState?.originMismatch ? (
                    <View
                      style={[
                        styles.banner,
                        { borderColor: c.statusWarning, backgroundColor: c.surface0 },
                      ]}
                    >
                      <Text style={{ color: c.statusWarning, fontSize: fontSm, fontWeight: "600" }}>
                        目标端点已变更：已保存密钥绑定在 {secretState.boundProtocol} / {secretState.boundOrigin}，
                        系统已拒绝向新端点发送旧密钥。
                      </Text>
                      <Pressable
                        disabled={secretBusy}
                        onPress={() => void handleSaveApiKey(true)}
                        style={[styles.btn, { borderColor: c.statusWarning, alignSelf: "flex-start" }]}
                      >
                        <Text style={{ color: c.statusWarning, fontSize: fontSm, fontWeight: "600" }}>
                          确认将原密钥重新绑定至当前端点
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}

                  <TextInput
                    value={apiKeyInput}
                    onChangeText={handleApiKeyChange}
                    secureTextEntry
                    placeholder="输入新 API Key（留空保存将清除）"
                    placeholderTextColor={c.foregroundMuted}
                    style={inputStyle}
                  />
                  <View style={styles.rowGap}>
                    <Pressable
                      disabled={secretBusy}
                      onPress={() => void handleSaveApiKey(false)}
                      style={[styles.btn, { borderColor: c.accent, backgroundColor: c.accent }]}
                    >
                      <Text style={{ color: c.accentForeground, fontSize: fontSm, fontWeight: "600" }}>
                        {apiKeyInput.trim() ? "保存并绑定密钥" : "清除已存密钥"}
                      </Text>
                    </Pressable>
                  </View>
                  {secretError ? (
                    <Text style={{ color: c.statusDanger, fontSize: fontSm }}>{secretError}</Text>
                  ) : null}
                </View>
              ) : null}

              <View style={{ padding: 12, gap: 10 }}>
                <View style={styles.rowGap}>
                  <Pressable
                    disabled={modelsLoading}
                    onPress={() => void handleDiscoverModels()}
                    style={[styles.btn, { borderColor: c.border, backgroundColor: c.surface0 }]}
                  >
                    <Icon name="ListFilter" size={13} color={c.foreground} />
                    <Text style={{ color: c.foreground, fontSize: fontSm }}>
                      {modelsLoading ? "探测中…" : "探测可用模型"}
                    </Text>
                  </Pressable>
                  <Pressable
                    disabled={testRunning}
                    onPress={() => void handleTestSummary()}
                    style={[styles.btn, { borderColor: c.accent, backgroundColor: c.surface0 }]}
                  >
                    <Icon name="Sparkles" size={13} color={c.accent} />
                    <Text style={{ color: c.accent, fontSize: fontSm, fontWeight: "600" }}>
                      {testRunning ? "试跑中…" : "测试生成小结"}
                    </Text>
                  </Pressable>
                </View>

                {discoveredModels.length > 0 ? (
                  <View style={styles.modelChips}>
                    {discoveredModels.slice(0, 16).map((m) => (
                      <Pressable
                        key={m.id}
                        onPress={() =>
                          controller.patchDraft(
                            currentDraft.aiSummaryEngine === "http"
                              ? { httpModel: m.id }
                              : { paseoModelMode: "fixed", paseoFixedModel: m.id },
                          )
                        }
                        style={[styles.chip, { borderColor: c.border, backgroundColor: c.surface0 }]}
                      >
                        <Text style={{ color: c.foreground, fontSize: fontSm }}>{m.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}

                {testError ? (
                  <Text style={{ color: c.statusDanger, fontSize: fontSm }}>{testError}</Text>
                ) : null}

                {testResult ? (
                  <View
                    style={[
                      styles.banner,
                      { borderColor: c.statusSuccess, backgroundColor: c.surface0 },
                    ]}
                  >
                    <Text style={{ color: c.statusSuccess, fontSize: fontSm, fontWeight: "600" }}>
                      试跑成功 · {testResult.model} · {testResult.durationMs}ms
                    </Text>
                    <Text style={{ color: c.foreground, fontSize: fontSm }}>
                      进展：{testResult.progress}
                    </Text>
                    <Text style={{ color: c.foregroundMuted, fontSize: fontSm }}>
                      下一步：{testResult.nextStep}
                    </Text>
                    {testResult.suggestedReplies.length > 0 ? (
                      <Text style={{ color: c.foregroundMuted, fontSize: fontSm }}>
                        建议回复：{testResult.suggestedReplies.join(" / ")}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
              </View>
            </SettingsCard>
          </SettingsSection>
        </View>
      )}
    </SettingsStateGate>
  );
}
