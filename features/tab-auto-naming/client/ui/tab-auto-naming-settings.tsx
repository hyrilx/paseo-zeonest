import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  useRpc,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
} from "@getpaseo/plugin/client/ui";
import {
  SettingsActionBar,
  SettingsStateGate,
  useDraftSettings,
  type DraftParseResult,
} from "../../../../kit/client";
import {
  discoverHttpModelsRpc,
  listPaseoModelsRpc,
  secretSaveRpc,
  secretStatusRpc,
  testNamingRpc,
  type PaseoModelOption,
} from "../../shared/contracts";
import {
  preferences,
  type HttpProtocol,
  type NamingEngine,
  type OverwritePolicy,
  type PaseoModelMode,
  type TabAutoNamingPreferences,
  type TitleLanguage,
  type TriggerMode,
} from "../../shared/settings";

interface TabAutoNamingDraft extends Omit<TabAutoNamingPreferences, "maxLength"> {
  maxLengthText: string;
}

const DEFAULT_SAMPLE_TRANSCRIPT =
  "用户：帮我排查 Paseo 插件构建后在客户端加载报找不到模块的问题，好像和 esbuild external 配置有关。\n"
  + "助手：我检查了 tools/build.mjs 的 external 列表和产出 bundle，发现打包时漏掉了部分宿主模块声明，已补充校验并修复。";

const ENGINE_OPTIONS: ReadonlyArray<{ label: string; value: NamingEngine }> = [
  { label: "Paseo 宿主模型（免独立 API Key）", value: "paseo" },
  { label: "自定义 HTTP 接口（低延迟 / 中转 / Ollama）", value: "http" },
];

const PASEO_MODEL_MODE_OPTIONS: ReadonlyArray<{ label: string; value: PaseoModelMode }> = [
  { label: "跟随当前对话的 Provider 与模型（推荐）", value: "follow_agent" },
  { label: "指定固定模型", value: "fixed" },
];

const HTTP_PROTOCOL_OPTIONS: ReadonlyArray<{ label: string; value: HttpProtocol }> = [
  { label: "OpenAI 兼容（/v1/chat/completions）", value: "openai" },
  { label: "Anthropic（/v1/messages）", value: "anthropic" },
];

const HTTP_TIMEOUT_OPTIONS = [
  { label: "5 秒", value: "5000" },
  { label: "10 秒", value: "10000" },
  { label: "15 秒（推荐）", value: "15000" },
  { label: "30 秒", value: "30000" },
  { label: "60 秒", value: "60000" },
] as const;

const TRIGGER_MODE_OPTIONS: ReadonlyArray<{ label: string; value: TriggerMode }> = [
  { label: "首轮对话结束后命名（推荐，兼顾问答更准）", value: "after_first_turn" },
  { label: "首条用户消息发出时立即命名（最快出标题）", value: "on_first_message" },
  { label: "首轮命名 + 每隔 N 轮复评更新（主题漂移时更新）", value: "periodic" },
];

const PERIODIC_INTERVAL_OPTIONS = [
  { label: "每 2 轮复评", value: "2" },
  { label: "每 3 轮复评（推荐）", value: "3" },
  { label: "每 4 轮复评", value: "4" },
  { label: "每 5 轮复评", value: "5" },
  { label: "每 8 轮复评", value: "8" },
  { label: "每 10 轮复评", value: "10" },
] as const;

const MAX_AUTO_RENAMES_OPTIONS = [
  { label: "最多 2 次", value: "2" },
  { label: "最多 3 次（推荐）", value: "3" },
  { label: "最多 5 次", value: "5" },
  { label: "最多 8 次", value: "8" },
  { label: "最多 10 次", value: "10" },
] as const;

const OVERWRITE_POLICY_OPTIONS: ReadonlyArray<{ label: string; value: OverwritePolicy }> = [
  { label: "覆盖默认标题，保护用户手动改名（推荐）", value: "smart" },
  { label: "仅在 Tab 标题为空时命名", value: "empty_only" },
  { label: "始终按策略自动更新标题", value: "always" },
];

const LANGUAGE_OPTIONS: ReadonlyArray<{ label: string; value: TitleLanguage }> = [
  { label: "跟随对话主要语言（推荐）", value: "auto" },
  { label: "始终输出中文", value: "zh" },
  { label: "Always output English", value: "en" },
];

const CONTEXT_TURNS_OPTIONS = [
  { label: "最近 1 轮", value: "1" },
  { label: "最近 2 轮", value: "2" },
  { label: "最近 3 轮（推荐）", value: "3" },
  { label: "最近 5 轮", value: "5" },
  { label: "最近 8 轮", value: "8" },
] as const;

const CONTEXT_CHARS_OPTIONS = [
  { label: "1,500 字符（轻量省 Token）", value: "1500" },
  { label: "4,000 字符（推荐）", value: "4000" },
  { label: "8,000 字符", value: "8000" },
  { label: "12,000 字符（完整上下文）", value: "12000" },
] as const;

const MAX_LENGTH_PRESETS = [12, 18, 24, 36] as const;

function toDraft(values: TabAutoNamingPreferences): TabAutoNamingDraft {
  return {
    ...values,
    maxLengthText: String(values.maxLength),
  };
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function parseDraft(draft: TabAutoNamingDraft): DraftParseResult<TabAutoNamingPreferences> {
  const trimmedMax = draft.maxLengthText.trim();
  const parsedMaxLength = /^\d+$/.test(trimmedMax) ? Number(trimmedMax) : Number.NaN;
  if (!Number.isInteger(parsedMaxLength) || parsedMaxLength < 6 || parsedMaxLength > 80) {
    return { ok: false, error: "最大字数须为 6～80 之间的整数。" };
  }

  if (draft.engine === "paseo" && draft.paseoModelMode === "fixed" && !draft.paseoProviderModel.trim()) {
    return { ok: false, error: "指定固定模型模式下，请填写或选择一个 Paseo 宿主模型（格式：provider/model）。" };
  }

  if (draft.engine === "http") {
    if (!draft.httpBaseUrl.trim() || !isValidHttpUrl(draft.httpBaseUrl)) {
      return { ok: false, error: "请填写有效的自定义 HTTP 接口 Base URL（需以 http:// 或 https:// 开头）。" };
    }
    if (!draft.httpModel.trim()) {
      return { ok: false, error: "请填写或获取并选择一个自定义 HTTP 模型名称。" };
    }
  }

  const candidate = {
    engine: draft.engine,
    paseoModelMode: draft.paseoModelMode,
    paseoProviderModel: draft.paseoProviderModel.trim(),
    paseoThinkingOptionId: draft.paseoThinkingOptionId.trim(),
    httpProtocol: draft.httpProtocol,
    httpBaseUrl: draft.httpBaseUrl.trim(),
    httpModel: draft.httpModel.trim(),
    httpTimeoutMs: draft.httpTimeoutMs,
    triggerMode: draft.triggerMode,
    periodicIntervalTurns: draft.periodicIntervalTurns,
    maxAutoRenames: draft.maxAutoRenames,
    includeSubagents: draft.includeSubagents,
    overwritePolicy: draft.overwritePolicy,
    maxLength: parsedMaxLength,
    language: draft.language,
    includeEmoji: draft.includeEmoji,
    extraPrompt: draft.extraPrompt,
    contextTurns: draft.contextTurns,
    maxContextChars: draft.maxContextChars,
  };

  const parsed = preferences.schema.safeParse(candidate);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((issue) => issue.message).filter(Boolean).join("；");
    return { ok: false, error: msg || "配置格式无效，请检查输入项。" };
  }
  return { ok: true, data: parsed.data };
}

interface TestPreviewState {
  title: string | null;
  keptExisting: boolean;
  durationMs: number;
  engineUsed: "paseo" | "http";
  modelUsed: string;
}

export function TabAutoNamingSettings({ theme, layout }: PluginSurfaceProps) {
  const { colors } = theme;
  const controller = useDraftSettings(preferences, {
    toDraft,
    parseDraft,
    savedMessage: "Tab 自动命名配置已保存，立即生效。",
  });
  const disabled = controller.busy || controller.stale;
  const buttonMinHeight = layout.compact ? 44 : 34;

  const fetchSecretStatus = useRpc(secretStatusRpc);
  const saveSecret = useRpc(secretSaveRpc);
  const fetchPaseoModels = useRpc(listPaseoModelsRpc);
  const discoverModels = useRpc(discoverHttpModelsRpc);
  const runTestNaming = useRpc(testNamingRpc);

  const [secretState, setSecretState] = useState<{ hasApiKey: boolean; maskedKey: string | null }>({
    hasApiKey: false,
    maskedKey: null,
  });
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [secretBusy, setSecretBusy] = useState(false);
  const [secretFeedback, setSecretFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [paseoModels, setPaseoModels] = useState<PaseoModelOption[]>([]);
  const [paseoModelsLoading, setPaseoModelsLoading] = useState(false);
  const [paseoModelsError, setPaseoModelsError] = useState<string | null>(null);

  const [httpModels, setHttpModels] = useState<string[]>([]);
  const [httpModelsLoading, setHttpModelsLoading] = useState(false);
  const [httpModelsError, setHttpModelsError] = useState<string | null>(null);

  const [sampleTranscript, setSampleTranscript] = useState(DEFAULT_SAMPLE_TRANSCRIPT);
  const [sampleCurrentTitle, setSampleCurrentTitle] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testPreview, setTestPreview] = useState<TestPreviewState | null>(null);

  const fetchSecretStatusRef = useRef(fetchSecretStatus);
  fetchSecretStatusRef.current = fetchSecretStatus;
  const fetchPaseoModelsRef = useRef(fetchPaseoModels);
  fetchPaseoModelsRef.current = fetchPaseoModels;

  useEffect(() => {
    let active = true;
    void fetchSecretStatusRef.current({})
      .then((res) => {
        if (active) setSecretState(res);
      })
      .catch(() => {});

    setPaseoModelsLoading(true);
    void fetchPaseoModelsRef.current({})
      .then((res) => {
        if (active) {
          setPaseoModels(res.models);
          setPaseoModelsError(null);
        }
      })
      .catch((error) => {
        if (active) {
          setPaseoModelsError(error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => {
        if (active) setPaseoModelsLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  async function handleSaveSecret(nextKey: string) {
    setSecretBusy(true);
    setSecretFeedback(null);
    try {
      const updated = await saveSecret({ apiKey: nextKey });
      setSecretState(updated);
      setApiKeyDraft("");
      setSecretFeedback({
        kind: "ok",
        text: updated.hasApiKey ? `密钥已安全保存（${updated.maskedKey}）。` : "已清除已保存密钥。",
      });
    } catch (error) {
      setSecretFeedback({
        kind: "error",
        text: error instanceof Error ? error.message : "保存密钥失败。",
      });
    } finally {
      setSecretBusy(false);
    }
  }

  async function handleReloadPaseoModels() {
    setPaseoModelsLoading(true);
    setPaseoModelsError(null);
    try {
      const res = await fetchPaseoModels({});
      setPaseoModels(res.models);
    } catch (error) {
      setPaseoModelsError(error instanceof Error ? error.message : "无法读取宿主模型列表。");
    } finally {
      setPaseoModelsLoading(false);
    }
  }

  async function handleDiscoverHttpModels(draft: TabAutoNamingDraft) {
    if (!draft.httpBaseUrl.trim() || !isValidHttpUrl(draft.httpBaseUrl)) {
      setHttpModelsError("请先填写有效的 http(s):// Base URL。");
      return;
    }
    setHttpModelsLoading(true);
    setHttpModelsError(null);
    try {
      const res = await discoverModels({
        protocol: draft.httpProtocol,
        baseUrl: draft.httpBaseUrl.trim(),
        apiKey: apiKeyDraft.trim() || undefined,
        keepExistingKey: true,
        timeoutMs: draft.httpTimeoutMs,
      });
      setHttpModels(res.models);
      if (res.models.length === 0) {
        setHttpModelsError("接口返回了空模型列表，请手动填写模型名。");
      }
    } catch (error) {
      setHttpModelsError(error instanceof Error ? error.message : "获取模型列表失败。");
    } finally {
      setHttpModelsLoading(false);
    }
  }

  async function handleRunTest(draft: TabAutoNamingDraft) {
    const parsed = parseDraft(draft);
    if (!parsed.ok) {
      setTestError(parsed.error);
      setTestPreview(null);
      return;
    }
    if (!sampleTranscript.trim()) {
      setTestError("请先输入一段示例对话内容。");
      setTestPreview(null);
      return;
    }
    setTestBusy(true);
    setTestError(null);
    try {
      const res = await runTestNaming({
        config: parsed.data,
        sampleTranscript: sampleTranscript.trim(),
        currentTitle: sampleCurrentTitle.trim() || null,
        apiKey: apiKeyDraft.trim() || undefined,
        keepExistingKey: true,
      });
      setTestPreview(res);
    } catch (error) {
      setTestPreview(null);
      setTestError(error instanceof Error ? error.message : "测试生成失败。");
    } finally {
      setTestBusy(false);
    }
  }

  const inputStyle = useMemo(() => ({
    minHeight: layout.compact ? 44 : 36,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface0,
    color: colors.foreground,
    fontSize: 13,
  }), [colors, layout.compact]);

  const multilineInputStyle = useMemo(() => ({
    ...inputStyle,
    minHeight: 84,
    textAlignVertical: "top" as const,
  }), [inputStyle]);

  return (
    <View
      testID="tab-auto-naming-settings-root"
      style={{ gap: layout.compact ? 14 : 18, backgroundColor: colors.surface0 }}
    >
      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取 Tab 自动命名配置…"
        errorLabel="无法读取 Tab 自动命名配置"
        invalidResetLabel="恢复默认 Tab 自动命名配置"
      >
        {(draft) => {
          const selectedPaseoModel = paseoModels.find((m) => m.value === draft.paseoProviderModel.trim()) ?? null;
          const thinkingOptions = [
            { label: "默认（沿用 Provider 设置）", value: "" },
            ...(selectedPaseoModel && selectedPaseoModel.thinkingOptions.length > 0
              ? selectedPaseoModel.thinkingOptions.map((opt) => ({ label: opt.label, value: opt.id }))
              : [
                { label: "关闭思考（off）", value: "off" },
                { label: "低思考（low）", value: "low" },
              ]),
          ];
          const thinkingValue = thinkingOptions.some((opt) => opt.value === draft.paseoThinkingOptionId)
            ? draft.paseoThinkingOptionId
            : "";

          return (
            <>
              <SettingsSection key={`engine-${controller.epoch}`} title="模型引擎">
                <SettingsCard>
                  <SettingsSelect
                    testID="tab-auto-naming-engine"
                    label="调用方式"
                    hint="Paseo 宿主模型零密钥开箱即用；自定义 HTTP 接口延迟更低且无后台进程开销。"
                    value={draft.engine}
                    options={ENGINE_OPTIONS}
                    disabled={disabled}
                    onValueChange={(engine) => controller.patchDraft({ engine })}
                  />

                  {draft.engine === "paseo" ? (
                    <>
                      <SettingsSelect
                        testID="tab-auto-naming-paseo-mode"
                        label="模型来源"
                        hint="跟随当前对话会自动沿用该 Tab 的 Provider 与模型；指定固定模型便于统一选用快模型。"
                        value={draft.paseoModelMode}
                        options={PASEO_MODEL_MODE_OPTIONS}
                        disabled={disabled}
                        onValueChange={(paseoModelMode) => controller.patchDraft({ paseoModelMode })}
                      />

                      {draft.paseoModelMode === "fixed" ? (
                        <StackedFieldRow
                          label="指定宿主模型"
                          hint="格式为 provider/model，例如 pi/deepseek/deepseek-flash。可手填或从下方已就绪模型点选。"
                          error={paseoModelsError}
                          colors={colors}
                        >
                          <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 8 }}>
                            <TextInput
                              testID="tab-auto-naming-paseo-model"
                              value={draft.paseoProviderModel}
                              editable={!disabled}
                              placeholder="例如 pi/deepseek/deepseek-flash"
                              placeholderTextColor={colors.foregroundMuted}
                              onChangeText={(paseoProviderModel) => controller.patchDraft({ paseoProviderModel })}
                              style={[inputStyle, { flex: 1 }]}
                            />
                            <InlineButton
                              testID="tab-auto-naming-refresh-paseo-models"
                              label={paseoModelsLoading ? "刷新中…" : "刷新列表"}
                              icon="RefreshCw"
                              disabled={paseoModelsLoading}
                              minHeight={buttonMinHeight}
                              colors={colors}
                              onPress={() => { void handleReloadPaseoModels(); }}
                            />
                          </View>
                          {paseoModels.length > 0 ? (
                            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                              {paseoModels.slice(0, 16).map((item) => {
                                const selected = draft.paseoProviderModel.trim() === item.value;
                                return (
                                  <SelectableChip
                                    key={item.value}
                                    label={`${item.providerLabel} · ${item.label}`}
                                    selected={selected}
                                    disabled={disabled}
                                    colors={colors}
                                    onPress={() => controller.patchDraft({ paseoProviderModel: item.value })}
                                  />
                                );
                              })}
                            </View>
                          ) : null}
                        </StackedFieldRow>
                      ) : null}

                      <SettingsSelect
                        testID="tab-auto-naming-paseo-thinking"
                        label="思考强度覆盖"
                        hint="命名属于轻量摘要任务，如所选模型支持关闭或低思考可显著降低耗时。"
                        value={thinkingValue}
                        options={thinkingOptions}
                        disabled={disabled}
                        onValueChange={(paseoThinkingOptionId) => controller.patchDraft({ paseoThinkingOptionId })}
                      />
                    </>
                  ) : (
                    <>
                      <SettingsSelect
                        testID="tab-auto-naming-http-protocol"
                        label="接口协议"
                        value={draft.httpProtocol}
                        options={HTTP_PROTOCOL_OPTIONS}
                        disabled={disabled}
                        onValueChange={(httpProtocol) => controller.patchDraft({ httpProtocol })}
                      />

                      <StackedFieldRow
                        label="Base URL"
                        hint="支持根地址或 /v1 路径（如 https://api.openai.com/v1、http://127.0.0.1:11434/v1）。"
                        colors={colors}
                      >
                        <TextInput
                          testID="tab-auto-naming-http-url"
                          value={draft.httpBaseUrl}
                          editable={!disabled}
                          autoCapitalize="none"
                          autoCorrect={false}
                          placeholder="https://api.openai.com/v1"
                          placeholderTextColor={colors.foregroundMuted}
                          onChangeText={(httpBaseUrl) => controller.patchDraft({ httpBaseUrl })}
                          style={[inputStyle, { width: "100%" }]}
                        />
                      </StackedFieldRow>

                      <StackedFieldRow
                        label="模型名称"
                        hint="建议选用轻量快速模型（如 gpt-4o-mini、deepseek-chat、claude-haiku-4-5）。"
                        error={httpModelsError}
                        colors={colors}
                      >
                        <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 8 }}>
                          <TextInput
                            testID="tab-auto-naming-http-model"
                            value={draft.httpModel}
                            editable={!disabled}
                            autoCapitalize="none"
                            autoCorrect={false}
                            placeholder="例如 gpt-4o-mini"
                            placeholderTextColor={colors.foregroundMuted}
                            onChangeText={(httpModel) => controller.patchDraft({ httpModel })}
                            style={[inputStyle, { flex: 1 }]}
                          />
                          <InlineButton
                            testID="tab-auto-naming-discover-models"
                            label={httpModelsLoading ? "获取中…" : "获取模型"}
                            icon="Search"
                            disabled={httpModelsLoading || disabled}
                            minHeight={buttonMinHeight}
                            colors={colors}
                            onPress={() => { void handleDiscoverHttpModels(draft); }}
                          />
                        </View>
                        {httpModels.length > 0 ? (
                          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                            {httpModels.slice(0, 20).map((modelId) => (
                              <SelectableChip
                                key={modelId}
                                label={modelId}
                                selected={draft.httpModel.trim() === modelId}
                                disabled={disabled}
                                colors={colors}
                                onPress={() => controller.patchDraft({ httpModel: modelId })}
                              />
                            ))}
                          </View>
                        ) : null}
                      </StackedFieldRow>

                      <SettingsSelect
                        testID="tab-auto-naming-http-timeout"
                        label="请求超时"
                        value={String(draft.httpTimeoutMs)}
                        options={HTTP_TIMEOUT_OPTIONS}
                        disabled={disabled}
                        onValueChange={(value) => controller.patchDraft({ httpTimeoutMs: Number(value) })}
                      />

                      <StackedFieldRow
                        label="API Key（服务端受限存储）"
                        hint={
                          secretState.hasApiKey
                            ? `当前状态：已配置（${secretState.maskedKey}），仅存服务端 0600 独立文件，不进普通设置 JSON。`
                            : "当前状态：未配置。本地免密网关（如 Ollama）可留空；输入后点击「保存密钥」单独落盘。"
                        }
                        colors={colors}
                      >
                        <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 8 }}>
                          <TextInput
                            testID="tab-auto-naming-api-key-input"
                            value={apiKeyDraft}
                            editable={!secretBusy}
                            secureTextEntry
                            autoCapitalize="none"
                            autoCorrect={false}
                            placeholder={secretState.hasApiKey ? "输入新密钥以覆盖已存密钥" : "输入 API Key（sk-...）"}
                            placeholderTextColor={colors.foregroundMuted}
                            onChangeText={(text) => {
                              setApiKeyDraft(text);
                              setSecretFeedback(null);
                            }}
                            style={[inputStyle, { flex: 1 }]}
                          />
                          <View style={{ flexDirection: "row", gap: 8 }}>
                            <InlineButton
                              testID="tab-auto-naming-save-key"
                              label={secretBusy ? "保存中…" : "保存密钥"}
                              icon="KeyRound"
                              variant="primary"
                              disabled={secretBusy || !apiKeyDraft.trim()}
                              minHeight={buttonMinHeight}
                              colors={colors}
                              onPress={() => { void handleSaveSecret(apiKeyDraft); }}
                            />
                            {secretState.hasApiKey ? (
                              <InlineButton
                                testID="tab-auto-naming-clear-key"
                                label="清除"
                                icon="Trash2"
                                disabled={secretBusy}
                                minHeight={buttonMinHeight}
                                colors={colors}
                                onPress={() => { void handleSaveSecret(""); }}
                              />
                            ) : null}
                          </View>
                        </View>
                        {secretFeedback ? (
                          <Text
                            style={{
                              fontSize: 12,
                              color: secretFeedback.kind === "ok" ? colors.statusSuccess : colors.statusDanger,
                            }}
                          >
                            {secretFeedback.text}
                          </Text>
                        ) : null}
                      </StackedFieldRow>
                    </>
                  )}
                </SettingsCard>
              </SettingsSection>

              <SettingsSection key={`timing-${controller.epoch}`} title="命名时机与保护">
                <SettingsCard>
                  <SettingsSelect
                    testID="tab-auto-naming-trigger-mode"
                    label="触发时机"
                    value={draft.triggerMode}
                    options={TRIGGER_MODE_OPTIONS}
                    disabled={disabled}
                    onValueChange={(triggerMode) => controller.patchDraft({ triggerMode })}
                  />

                  {draft.triggerMode === "periodic" ? (
                    <>
                      <SettingsSelect
                        testID="tab-auto-naming-periodic-interval"
                        label="复评轮次间隔"
                        hint="首轮命名后，每隔指定对话轮数重新评估；若主题未明显转移则保持原标题。"
                        value={String(draft.periodicIntervalTurns)}
                        options={PERIODIC_INTERVAL_OPTIONS}
                        disabled={disabled}
                        onValueChange={(val) => controller.patchDraft({ periodicIntervalTurns: Number(val) })}
                      />
                      <SettingsSelect
                        testID="tab-auto-naming-max-renames"
                        label="单会话最大自动命名次数"
                        hint="达到上限后停止自动更新，仍可通过命令中心或 /rename 手动触发。"
                        value={String(draft.maxAutoRenames)}
                        options={MAX_AUTO_RENAMES_OPTIONS}
                        disabled={disabled}
                        onValueChange={(val) => controller.patchDraft({ maxAutoRenames: Number(val) })}
                      />
                    </>
                  ) : null}

                  <SettingsSelect
                    testID="tab-auto-naming-overwrite-policy"
                    label="已有标题处理"
                    hint="智能保护允许首轮覆盖 Paseo 默认生成标题，但跳过创建时手动指定的标题，且检测到用户改名后自动锁定。"
                    value={draft.overwritePolicy}
                    options={OVERWRITE_POLICY_OPTIONS}
                    disabled={disabled}
                    onValueChange={(overwritePolicy) => controller.patchDraft({ overwritePolicy })}
                  />

                  <SettingsSwitch
                    testID="tab-auto-naming-include-subagents"
                    label="同时自动命名子 Agent"
                    hint="默认仅命名主对话 Tab；后台辅助会话（background）在任何情况下均会被跳过。"
                    value={draft.includeSubagents}
                    disabled={disabled}
                    onValueChange={(includeSubagents) => controller.patchDraft({ includeSubagents })}
                  />
                </SettingsCard>
              </SettingsSection>

              <SettingsSection key={`style-${controller.epoch}`} title="标题风格与上下文">
                <SettingsCard>
                  <StackedFieldRow
                    first
                    label="最大字数"
                    hint="限制范围 6～80 字符（按 Unicode 字符计数），同时作为提示词约束与最终截断上限。"
                    colors={colors}
                  >
                    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                      <TextInput
                        testID="tab-auto-naming-max-length"
                        value={draft.maxLengthText}
                        editable={!disabled}
                        keyboardType="number-pad"
                        placeholder="18"
                        placeholderTextColor={colors.foregroundMuted}
                        onChangeText={(maxLengthText) => controller.patchDraft({ maxLengthText })}
                        style={[inputStyle, { width: 80 }]}
                      />
                      {MAX_LENGTH_PRESETS.map((preset) => (
                        <SelectableChip
                          key={preset}
                          label={`${preset} 字`}
                          selected={draft.maxLengthText.trim() === String(preset)}
                          disabled={disabled}
                          colors={colors}
                          onPress={() => controller.patchDraft({ maxLengthText: String(preset) })}
                        />
                      ))}
                    </View>
                  </StackedFieldRow>

                  <SettingsSelect
                    testID="tab-auto-naming-language"
                    label="输出语言"
                    value={draft.language}
                    options={LANGUAGE_OPTIONS}
                    disabled={disabled}
                    onValueChange={(language) => controller.patchDraft({ language })}
                  />

                  <SettingsSwitch
                    testID="tab-auto-naming-include-emoji"
                    label="附带表情符号（Emoji）"
                    hint="开启后在标题前添加 1 个贴切的表情符号，便于快速扫视多个 Tab。"
                    value={draft.includeEmoji}
                    disabled={disabled}
                    onValueChange={(includeEmoji) => controller.patchDraft({ includeEmoji })}
                  />

                  <StackedFieldRow
                    label="附加提示词"
                    hint={`可选，追加至系统提示词（${[...draft.extraPrompt].length} / 2000 字符）。例如指定前缀规范、动宾短语或专业术语保留规则。`}
                    colors={colors}
                  >
                    <TextInput
                      testID="tab-auto-naming-extra-prompt"
                      value={draft.extraPrompt}
                      editable={!disabled}
                      multiline
                      placeholder="例如：优先使用「动词+核心对象」短语，保留关键文件名或模块名，不要使用「探讨」「问题」等泛词。"
                      placeholderTextColor={colors.foregroundMuted}
                      onChangeText={(extraPrompt) => controller.patchDraft({ extraPrompt })}
                      style={[multilineInputStyle, { width: "100%" }]}
                    />
                  </StackedFieldRow>

                  <SettingsSelect
                    testID="tab-auto-naming-context-turns"
                    label="参考对话轮数"
                    hint="超过轮数时自动保留首轮意图 + 最近若干轮对话。"
                    value={String(draft.contextTurns)}
                    options={CONTEXT_TURNS_OPTIONS}
                    disabled={disabled}
                    onValueChange={(val) => controller.patchDraft({ contextTurns: Number(val) })}
                  />

                  <SettingsSelect
                    testID="tab-auto-naming-context-chars"
                    label="上下文字符上限"
                    hint="超长代码块会自动压缩，仅聚焦用户提问与助手回复正文。"
                    value={String(draft.maxContextChars)}
                    options={CONTEXT_CHARS_OPTIONS}
                    disabled={disabled}
                    onValueChange={(val) => controller.patchDraft({ maxContextChars: Number(val) })}
                  />
                </SettingsCard>
              </SettingsSection>

              <SettingsActionBar
                controller={controller}
                theme={theme}
                layout={layout}
                hint="保存后立即生效，无需重载插件。"
              />

              <SettingsSection title="测试生成预览">
                <SettingsCard>
                  <StackedFieldRow
                    first
                    label="示例对话内容"
                    hint="使用当前表单草稿与所选引擎直接试跑（不会改动任何真实 Tab，关闭功能时亦可先配通验证）。"
                    colors={colors}
                  >
                    <TextInput
                      testID="tab-auto-naming-sample-transcript"
                      value={sampleTranscript}
                      editable={!testBusy}
                      multiline
                      placeholder="粘贴一段示例对话…"
                      placeholderTextColor={colors.foregroundMuted}
                      onChangeText={setSampleTranscript}
                      style={[multilineInputStyle, { width: "100%" }]}
                    />
                    {draft.triggerMode === "periodic" ? (
                      <TextInput
                        testID="tab-auto-naming-sample-current-title"
                        value={sampleCurrentTitle}
                        editable={!testBusy}
                        placeholder="可选：填写模拟原标题以测试周期复评 KEEP 判定"
                        placeholderTextColor={colors.foregroundMuted}
                        onChangeText={setSampleCurrentTitle}
                        style={[inputStyle, { width: "100%" }]}
                      />
                    ) : null}
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      <InlineButton
                        testID="tab-auto-naming-run-test"
                        label={testBusy ? "生成中…" : "测试生成"}
                        icon="Sparkles"
                        variant="primary"
                        disabled={testBusy}
                        minHeight={buttonMinHeight}
                        colors={colors}
                        onPress={() => { void handleRunTest(draft); }}
                      />
                      <InlineButton
                        testID="tab-auto-naming-fill-sample"
                        label="恢复示例"
                        icon="RotateCcw"
                        disabled={testBusy}
                        minHeight={buttonMinHeight}
                        colors={colors}
                        onPress={() => {
                          setSampleTranscript(DEFAULT_SAMPLE_TRANSCRIPT);
                          setSampleCurrentTitle("");
                          setTestError(null);
                        }}
                      />
                    </View>

                    {testError ? (
                      <Text
                        testID="tab-auto-naming-test-error"
                        accessibilityRole="alert"
                        style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 18 }}
                      >
                        {testError}
                      </Text>
                    ) : null}

                    {testPreview ? (
                      <View
                        testID="tab-auto-naming-test-result"
                        style={{
                          padding: 12,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: colors.border,
                          backgroundColor: colors.surface1,
                          gap: 4,
                        }}
                      >
                        <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>
                          {testPreview.keptExisting
                            ? `保持原标题（KEEP）：${testPreview.title ?? ""}`
                            : testPreview.title ?? "（模型未返回有效标题）"}
                        </Text>
                        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                          {`引擎：${testPreview.engineUsed === "paseo" ? "Paseo 宿主模型" : "自定义 HTTP"} · 模型：${testPreview.modelUsed} · 耗时：${testPreview.durationMs} ms`}
                        </Text>
                      </View>
                    ) : null}
                  </StackedFieldRow>
                </SettingsCard>
              </SettingsSection>
            </>
          );
        }}
      </SettingsStateGate>
    </View>
  );
}

function StackedFieldRow({
  first = false,
  label,
  hint,
  error,
  colors,
  children,
}: {
  first?: boolean;
  label: string;
  hint?: string;
  error?: string | null;
  colors: PluginSurfaceProps["theme"]["colors"];
  children: React.ReactNode;
}) {
  return (
    <View
      style={{
        paddingHorizontal: 14,
        paddingVertical: 12,
        gap: 8,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: colors.border,
      }}
    >
      <View style={{ gap: 2 }}>
        <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "500", lineHeight: 20 }}>
          {label}
        </Text>
        {hint ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
            {hint}
          </Text>
        ) : null}
      </View>
      <View style={{ gap: 8 }}>{children}</View>
      {error ? (
        <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function SelectableChip({
  label,
  selected,
  disabled,
  colors,
  onPress,
}: {
  label: string;
  selected: boolean;
  disabled: boolean;
  colors: PluginSurfaceProps["theme"]["colors"];
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={() => {
        if (!disabled) onPress();
      }}
      style={({ pressed }) => {
        let backgroundColor = colors.surface1;
        if (selected) backgroundColor = colors.accent;
        else if (pressed) backgroundColor = colors.surface2;
        return {
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: selected ? colors.accent : colors.border,
          backgroundColor,
          opacity: disabled ? 0.5 : 1,
        };
      }}
    >
      <Text
        style={{
          color: selected ? colors.accentForeground : colors.foreground,
          fontSize: 12,
          fontWeight: selected ? "600" : "400",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function InlineButton({
  testID,
  label,
  icon,
  variant = "secondary",
  disabled,
  minHeight,
  colors,
  onPress,
}: {
  testID: string;
  label: string;
  icon: string;
  variant?: "primary" | "secondary";
  disabled: boolean;
  minHeight: number;
  colors: PluginSurfaceProps["theme"]["colors"];
  onPress(): void;
}) {
  const isPrimary = variant === "primary" && !disabled;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        if (!disabled) onPress();
      }}
      style={({ pressed }) => {
        let backgroundColor = colors.surface0;
        if (isPrimary) backgroundColor = colors.accent;
        else if (pressed) backgroundColor = colors.surface2;
        let opacity = 1;
        if (disabled) opacity = 0.5;
        else if (pressed) opacity = 0.85;
        return {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          minHeight,
          paddingHorizontal: 12,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: isPrimary ? colors.accent : colors.border,
          backgroundColor,
          opacity,
        };
      }}
    >
      <Icon
        name={icon}
        size={14}
        color={isPrimary ? colors.accentForeground : colors.foregroundMuted}
      />
      <Text
        style={{
          color: isPrimary ? colors.accentForeground : colors.foreground,
          fontSize: 13,
          fontWeight: variant === "primary" ? "600" : "500",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
