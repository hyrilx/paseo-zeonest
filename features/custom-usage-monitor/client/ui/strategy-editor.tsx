import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { testStrategyRpc } from "../../shared/contracts";
import { evaluateStrategyReport } from "../../shared/evaluate";
import {
  FORMULA_HELPER_DOCS,
  flattenJsonFields,
  validateFormula,
  type FormulaEvalContext,
  type JsonFieldSuggestion,
} from "../../shared/formula";
import { getUsageIcon } from "../../shared/icons";
import {
  DEFAULT_RESET_RULE,
  MAX_BALANCES,
  MAX_DETAILS,
  MAX_HEADERS,
  MAX_WINDOWS,
  slugifyStrategyId,
  strategyWriteInputSchema,
  type AuthType,
  type BalanceRule,
  type BalanceUnit,
  type DetailRule,
  type HttpMethod,
  type PctScale,
  type RefreshMode,
  type StrategyWriteInput,
  type WindowCalcMode,
  type WindowRule,
} from "../../shared/schema";
import { IconPicker } from "./icon-picker";
import { JsonFieldExplorer } from "./json-field-explorer";
import { ResetRuleEditor } from "./reset-rule-editor";
import { UsagePreviewCard } from "./usage-preview-card";

const METHOD_OPTIONS: readonly { value: HttpMethod; label: string }[] = [
  { value: "GET", label: "GET" },
  { value: "POST", label: "POST" },
];

const AUTH_OPTIONS: readonly { value: AuthType; label: string }[] = [
  { value: "bearer", label: "Bearer Token（Authorization: Bearer）" },
  { value: "header", label: "自定义请求头（如 x-api-key）" },
  { value: "query", label: "URL Query 参数（如 ?api_key=...）" },
  { value: "none", label: "无默认鉴权（自行配置请求头）" },
];

const REFRESH_OPTIONS: readonly { value: RefreshMode; label: string }[] = [
  { value: "automatic", label: "自动刷新（跟随 Paseo 默认 5 分钟缓存）" },
  { value: "manual", label: "仅手动刷新（点击刷新时才请求网关）" },
];

const WINDOW_MODE_OPTIONS: readonly { value: WindowCalcMode; label: string }[] = [
  { value: "used_limit", label: "已用量 ÷ 总额度" },
  { value: "remaining_limit", label: "剩余量 ÷ 总额度（自动转为已用比例）" },
  { value: "direct_pct", label: "直接读取百分比字段" },
  { value: "formula", label: "完全自定义百分比公式（0~100）" },
];

const PCT_SCALE_OPTIONS: readonly { value: PctScale; label: string }[] = [
  { value: "auto", label: "自动识别（0~1 乘 100，>1 按百分数）" },
  { value: "0_100", label: "按 0~100 百分数读取" },
  { value: "0_1", label: "按 0~1 小数比例读取（×100）" },
];

const BALANCE_UNIT_OPTIONS: readonly { value: BalanceUnit; label: string }[] = [
  { value: "usd", label: "USD ($)" },
  { value: "credits", label: "Credits（通用点数/非美元币种）" },
  { value: "requests", label: "Requests（请求次数）" },
  { value: "tokens", label: "Tokens（Token 数）" },
];

type FormulaTarget =
  | { kind: "planLabel" }
  | { kind: "accountLabel" }
  | { kind: "window"; index: number; field: "usedFormula" | "remainingFormula" | "limitFormula" | "pctFormula" | "reset" }
  | { kind: "balance"; index: number; field: "usedFormula" | "remainingFormula" | "limitFormula" | "reset" }
  | { kind: "detail"; index: number };

interface TestRunState {
  mode: "live" | "mock";
  ok: boolean;
  httpStatus: number | null;
  latencyMs: number;
  rawPreview: string | null;
  rawPreview2: string | null;
  fields: JsonFieldSuggestion[];
  res: unknown;
  res2?: unknown;
  error: string | null;
}

export interface StrategyEditorProps {
  initialDraft: StrategyWriteInput;
  previousId?: string;
  hasSavedKey: boolean;
  savedKeyPreview: string;
  existingIds: readonly string[];
  initialSampleJson?: string;
  initialSampleJson2?: string;
  onCancel(): void;
  onSave(draft: StrategyWriteInput, previousId?: string): Promise<void>;
  theme: PluginTheme;
  compact: boolean;
}

function formulaTargetLabel(target: FormulaTarget | null, draft: StrategyWriteInput): string | null {
  if (!target) return null;
  if (target.kind === "planLabel") return "套餐徽标";
  if (target.kind === "accountLabel") return "底部账号标签";
  if (target.kind === "window") {
    const win = draft.windows[target.index];
    const name = win?.label || `窗口 #${target.index + 1}`;
    const map = {
      usedFormula: "已用量公式",
      remainingFormula: "剩余量公式",
      limitFormula: "总额度公式",
      pctFormula: "百分比公式",
      reset: "重置时间公式",
    };
    return `${name} · ${map[target.field]}`;
  }
  if (target.kind === "balance") {
    const bal = draft.balances[target.index];
    const name = bal?.label || `余额 #${target.index + 1}`;
    const map = {
      usedFormula: "已用公式",
      remainingFormula: "剩余公式",
      limitFormula: "上限公式",
      reset: "重置时间公式",
    };
    return `${name} · ${map[target.field]}`;
  }
  const det = draft.details[target.index];
  return `${det?.label || `明细 #${target.index + 1}`} · 数值公式`;
}

function formulaHintError(expr: string, allowEmpty = true): string | null {
  const trimmed = expr.trim();
  if (!trimmed) return allowEmpty ? null : "请填写公式或字段路径";
  const result = validateFormula(trimmed);
  return result.ok ? null : result.error;
}

export function StrategyEditor({
  initialDraft,
  previousId,
  hasSavedKey,
  savedKeyPreview,
  existingIds,
  initialSampleJson,
  initialSampleJson2,
  onCancel,
  onSave,
  theme,
  compact,
}: StrategyEditorProps) {
  const toast = useToast();
  const runTestRpc = useRpc(testStrategyRpc);

  const [draft, setDraft] = useState<StrategyWriteInput>(initialDraft);
  const [idTouched, setIdTouched] = useState(Boolean(previousId));
  const [showKey, setShowKey] = useState(false);
  const [showFormulaDocs, setShowFormulaDocs] = useState(false);
  const [showRawJson, setShowRawJson] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [debugTab, setDebugTab] = useState<"live" | "mock">(initialSampleJson ? "mock" : "live");
  const [mockJson, setMockJson] = useState(initialSampleJson ?? "");
  const [mockJson2, setMockJson2] = useState(initialSampleJson2 ?? "");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestRunState | null>(null);
  const [activeTarget, setActiveTarget] = useState<FormulaTarget | null>(null);

  const inputStyle = {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface0,
  };

  const labelStyle = {
    fontSize: 12,
    fontWeight: "500" as const,
    color: theme.colors.foreground,
  };

  const hintStyle = {
    fontSize: 11,
    lineHeight: 16,
    color: theme.colors.foregroundMuted,
  };

  // Live reactive preview context: uses either latest live test payload OR current valid mock JSON!
  const previewPayload = useMemo<{ ctx: FormulaEvalContext; fields: JsonFieldSuggestion[]; source: string } | null>(() => {
    if (debugTab === "mock" && mockJson.trim()) {
      try {
        const res = JSON.parse(mockJson);
        const res2 = mockJson2.trim() ? JSON.parse(mockJson2) : undefined;
        const fields: JsonFieldSuggestion[] = [
          ...flattenJsonFields(res),
          ...(res2 !== undefined ? flattenJsonFields(res2, { prefix: "res2" }) : []),
        ];
        return { ctx: { res, res2, headers: {}, status: 200 }, fields, source: "样例 JSON 实时计算" };
      } catch {
        return null;
      }
    }
    if (testResult?.ok) {
      return {
        ctx: { res: testResult.res, res2: testResult.res2, headers: {}, status: testResult.httpStatus ?? 200 },
        fields: testResult.fields,
        source: testResult.mode === "live" ? `实时响应（HTTP ${testResult.httpStatus} · ${testResult.latencyMs}ms）` : "样例调试",
      };
    }
    return null;
  }, [debugTab, mockJson, mockJson2, testResult]);

  const liveEvaluation = useMemo(() => {
    if (!previewPayload) return null;
    return evaluateStrategyReport(draft, previewPayload.ctx);
  }, [draft, previewPayload]);

  function patchDraft(patch: Partial<StrategyWriteInput>) {
    setDraft((prev) => ({ ...prev, ...patch }));
  }

  function patchRequest(patch: Partial<StrategyWriteInput["request"]>) {
    setDraft((prev) => ({ ...prev, request: { ...prev.request, ...patch } }));
  }

  function handleNameChange(name: string) {
    setDraft((prev) => ({
      ...prev,
      name,
      id: idTouched
        ? prev.id
        : slugifyStrategyId(
            name,
            existingIds.filter((existing) => existing !== previousId),
          ),
    }));
  }

  function insertFieldPath(path: string) {
    if (!activeTarget) return;
    setDraft((prev) => {
      if (activeTarget.kind === "planLabel") {
        return { ...prev, planLabel: `=${path}` };
      }
      if (activeTarget.kind === "accountLabel") {
        return { ...prev, accountLabel: `=${path}` };
      }
      if (activeTarget.kind === "window") {
        const windows = prev.windows.map((win, idx) => {
          if (idx !== activeTarget.index) return win;
          if (activeTarget.field === "reset") {
            return { ...win, reset: { ...win.reset, formula: path } };
          }
          return { ...win, [activeTarget.field]: path };
        });
        return { ...prev, windows };
      }
      if (activeTarget.kind === "balance") {
        const balances = prev.balances.map((bal, idx) => {
          if (idx !== activeTarget.index) return bal;
          if (activeTarget.field === "reset") {
            return { ...bal, reset: { ...bal.reset, formula: path } };
          }
          return { ...bal, [activeTarget.field]: path };
        });
        return { ...prev, balances };
      }
      const details = prev.details.map((det, idx) =>
        idx === activeTarget.index ? { ...det, valueFormula: path } : det,
      );
      return { ...prev, details };
    });
  }

  async function handleRunTest() {
    setSaveError(null);
    const parsed = strategyWriteInputSchema.safeParse(draft);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((issue) => issue.message).join("；");
      setSaveError(`配置校验未通过：${msg}`);
      return;
    }
    setTesting(true);
    try {
      const result = await runTestRpc({
        existingId: previousId,
        strategy: parsed.data,
        ...(debugTab === "mock" ? { mockJson, mockJson2: draft.request.secondary.enabled ? mockJson2 : undefined } : {}),
      });
      let parsedRes: unknown = undefined;
      let parsedRes2: unknown = undefined;
      if (result.rawPreview) {
        try {
          parsedRes = JSON.parse(result.rawPreview);
        } catch {
          parsedRes = undefined;
        }
      }
      if (result.rawPreview2) {
        try {
          parsedRes2 = JSON.parse(result.rawPreview2);
        } catch {
          parsedRes2 = undefined;
        }
      }
      setTestResult({
        mode: result.mode,
        ok: result.ok,
        httpStatus: result.httpStatus,
        latencyMs: result.latencyMs,
        rawPreview: result.rawPreview,
        rawPreview2: result.rawPreview2,
        fields: result.fields,
        res: parsedRes,
        res2: parsedRes2,
        error: result.error,
      });
      if (result.ok) {
        toast.show(
          result.mode === "live"
            ? `连接成功（HTTP ${result.httpStatus} · ${result.latencyMs}ms）`
            : "样例 JSON 解析成功，已更新卡片预览",
          { variant: "success" },
        );
      } else {
        toast.error(result.error ?? "测试失败");
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setTestResult({
        mode: debugTab,
        ok: false,
        httpStatus: null,
        latencyMs: 0,
        rawPreview: null,
        rawPreview2: null,
        fields: [],
        res: undefined,
        error: msg,
      });
      toast.error(msg);
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit() {
    setSaveError(null);
    const parsed = strategyWriteInputSchema.safeParse(draft);
    if (!parsed.success) {
      setSaveError(parsed.error.issues.map((issue) => issue.message).join("；"));
      return;
    }
    if (
      parsed.data.windows.length === 0 &&
      parsed.data.balances.length === 0 &&
      parsed.data.details.length === 0
    ) {
      setSaveError("请至少配置 1 个用量进度条、余额显示或附加明细项。");
      return;
    }
    // Check formula syntax across configured rules
    const formulaErrors: string[] = [];
    for (const win of parsed.data.windows) {
      if (win.mode === "used_limit") {
        const e1 = formulaHintError(win.usedFormula, false);
        const e2 = formulaHintError(win.limitFormula, false);
        if (e1) formulaErrors.push(`窗口「${win.label}」已用量公式：${e1}`);
        if (e2) formulaErrors.push(`窗口「${win.label}」总额度公式：${e2}`);
      } else if (win.mode === "remaining_limit") {
        const e1 = formulaHintError(win.remainingFormula, false);
        const e2 = formulaHintError(win.limitFormula, false);
        if (e1) formulaErrors.push(`窗口「${win.label}」剩余量公式：${e1}`);
        if (e2) formulaErrors.push(`窗口「${win.label}」总额度公式：${e2}`);
      } else {
        const e1 = formulaHintError(win.pctFormula, false);
        if (e1) formulaErrors.push(`窗口「${win.label}」百分比公式：${e1}`);
      }
    }
    for (const bal of parsed.data.balances) {
      if (!bal.usedFormula.trim() && !bal.remainingFormula.trim() && !bal.limitFormula.trim()) {
        formulaErrors.push(`余额「${bal.label}」请至少填写已用、剩余或总额公式之一`);
      }
      for (const [label, expr] of [
        ["已用", bal.usedFormula],
        ["剩余", bal.remainingFormula],
        ["总额", bal.limitFormula],
      ] as const) {
        const err = formulaHintError(expr, true);
        if (err) formulaErrors.push(`余额「${bal.label}」${label}公式：${err}`);
      }
    }
    for (const det of parsed.data.details) {
      const err = formulaHintError(det.valueFormula, false);
      if (err) formulaErrors.push(`明细「${det.label}」公式：${err}`);
    }
    if (formulaErrors.length > 0) {
      setSaveError(formulaErrors.join("；"));
      return;
    }

    setSaving(true);
    try {
      await onSave(parsed.data, previousId);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  function addWindow() {
    if (draft.windows.length >= MAX_WINDOWS) return;
    const index = draft.windows.length + 1;
    const next: WindowRule = {
      id: `window_${index}`,
      label: index === 1 ? "周期额度" : `额度窗口 ${index}`,
      shortLabel: "",
      summary: index === 1,
      mode: "used_limit",
      usedFormula: "",
      remainingFormula: "",
      limitFormula: "",
      pctFormula: "",
      pctScale: "auto",
      durationSeconds: null,
      reset: { ...DEFAULT_RESET_RULE },
    };
    patchDraft({ windows: [...draft.windows, next] });
  }

  function updateWindow(index: number, patch: Partial<WindowRule>) {
    patchDraft({
      windows: draft.windows.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    });
  }

  function removeWindow(index: number) {
    patchDraft({ windows: draft.windows.filter((_, idx) => idx !== index) });
  }

  function addBalance() {
    if (draft.balances.length >= MAX_BALANCES) return;
    const index = draft.balances.length + 1;
    const next: BalanceRule = {
      id: `balance_${index}`,
      label: index === 1 ? "账户余额" : `余额项 ${index}`,
      unit: "usd",
      usedFormula: "",
      remainingFormula: "",
      limitFormula: "",
      reset: { ...DEFAULT_RESET_RULE },
    };
    patchDraft({ balances: [...draft.balances, next] });
  }

  function updateBalance(index: number, patch: Partial<BalanceRule>) {
    patchDraft({
      balances: draft.balances.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    });
  }

  function removeBalance(index: number) {
    patchDraft({ balances: draft.balances.filter((_, idx) => idx !== index) });
  }

  function addDetail() {
    if (draft.details.length >= MAX_DETAILS) return;
    const index = draft.details.length + 1;
    const next: DetailRule = {
      id: `detail_${index}`,
      label: `附加信息 ${index}`,
      valueFormula: "",
    };
    patchDraft({ details: [...draft.details, next] });
  }

  function updateDetail(index: number, patch: Partial<DetailRule>) {
    patchDraft({
      details: draft.details.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    });
  }

  function removeDetail(index: number) {
    patchDraft({ details: draft.details.filter((_, idx) => idx !== index) });
  }

  function addHeader() {
    if (draft.request.headers.length >= MAX_HEADERS) return;
    patchRequest({ headers: [...draft.request.headers, { name: "", value: "" }] });
  }

  function updateHeader(index: number, patch: { name?: string; value?: string }) {
    patchRequest({
      headers: draft.request.headers.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    });
  }

  function removeHeader(index: number) {
    patchRequest({ headers: draft.request.headers.filter((_, idx) => idx !== index) });
  }

  const activeTargetLabel = formulaTargetLabel(activeTarget, draft);
  const iconDef = getUsageIcon(draft.icon);

  return (
    <View style={{ gap: compact ? 14 : 18 }}>
      {/* Top Subheader */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          paddingBottom: 6,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1, minWidth: 180 }}>
          <Pressable
            accessibilityRole="button"
            onPress={onCancel}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
            }}
          >
            <Icon name="ArrowLeft" size={14} color={theme.colors.foreground} />
            <Text style={{ fontSize: 12, color: theme.colors.foreground }}>返回列表</Text>
          </Pressable>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
            <Icon icon={{ svg: iconDef.svg }} size={16} color={theme.colors.accent} />
            <Text
              numberOfLines={1}
              style={{ fontSize: 15, fontWeight: "600", color: theme.colors.foreground, flexShrink: 1 }}
            >
              {previousId ? `编辑策略：${draft.name || previousId}` : "新建用量监控策略"}
            </Text>
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            disabled={testing}
            onPress={() => void handleRunTest()}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              opacity: testing ? 0.6 : 1,
            }}
          >
            <Icon name="Play" size={13} color={theme.colors.foreground} />
            <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foreground }}>
              {testing ? "测试中…" : debugTab === "live" ? "发送测试" : "解析样例"}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            disabled={saving}
            onPress={() => void handleSubmit()}
            style={{
              paddingHorizontal: 14,
              paddingVertical: 7,
              borderRadius: 8,
              backgroundColor: theme.colors.accent,
              opacity: saving ? 0.6 : 1,
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: "600", color: theme.colors.accentForeground }}>
              {saving ? "保存中…" : "保存策略"}
            </Text>
          </Pressable>
        </View>
      </View>

      {saveError ? (
        <View
          style={{
            padding: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.statusDanger,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Text style={{ fontSize: 12, lineHeight: 18, color: theme.colors.statusDanger }}>
            {saveError}
          </Text>
        </View>
      ) : null}

      {/* Section 1: Basic Info & Icon */}
      <SettingsSection title="1. 基础展示与图标">
        <SettingsCard>
          <View style={{ padding: 14, gap: 12 }}>
            <View style={{ flexDirection: compact ? "column" : "row", gap: 10 }}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={labelStyle}>策略名称（显示在 Paseo 用量卡片标题）</Text>
                <TextInput
                  value={draft.name}
                  onChangeText={handleNameChange}
                  placeholder="例如：OpenRouter 主力账号"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={inputStyle}
                />
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={labelStyle}>策略标识（唯一 ID，用于 Paseo 固定/排序）</Text>
                <TextInput
                  value={draft.id}
                  onChangeText={(id) => {
                    setIdTouched(true);
                    patchDraft({ id: id.trim().toLowerCase() });
                  }}
                  placeholder="例如：openrouter-main"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={inputStyle}
                />
                <Text style={hintStyle}>注册为原生源 ID：custom-usage.{draft.id || "..."}</Text>
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={labelStyle}>选择图标（单色矢量，自动适配明暗主题）</Text>
              <IconPicker
                value={draft.icon}
                onChange={(icon) => patchDraft({ icon })}
                theme={theme}
                compact={compact}
              />
            </View>

            <View style={{ flexDirection: compact ? "column" : "row", gap: 10 }}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={labelStyle}>套餐/分组徽标（可选，以 = 开头按公式计算）</Text>
                <TextInput
                  value={draft.planLabel}
                  onFocus={() => setActiveTarget({ kind: "planLabel" })}
                  onChangeText={(planLabel) => patchDraft({ planLabel })}
                  placeholder='例如：Pro 或 =data.is_free_tier ? "Free" : "Paid"'
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={inputStyle}
                />
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={labelStyle}>卡片底部账号标签（可选，以 = 开头按公式计算）</Text>
                <TextInput
                  value={draft.accountLabel}
                  onFocus={() => setActiveTarget({ kind: "accountLabel" })}
                  onChangeText={(accountLabel) => patchDraft({ accountLabel })}
                  placeholder="例如：主力中转 或 =data.username"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={inputStyle}
                />
              </View>
            </View>
          </View>

          <SettingsSwitch
            label="启用此监控策略"
            hint="停用后立即从 Paseo 用量列表隐藏，无需重载插件；保留配置便于随时恢复。"
            value={draft.enabled}
            onValueChange={(enabled) => patchDraft({ enabled })}
          />

          <SettingsSelect<RefreshMode>
            label="刷新策略"
            hint="「自动刷新」跟随 Paseo 5 分钟缓存；如网关接口计费或限流严格，建议选「仅手动刷新」。"
            value={draft.refresh}
            options={REFRESH_OPTIONS}
            onValueChange={(refresh) => patchDraft({ refresh })}
          />
        </SettingsCard>
      </SettingsSection>

      {/* Section 2: Gateway HTTP Request & Credentials */}
      <SettingsSection title="2. 网关接口与密钥">
        <SettingsCard>
          <SettingsSelect<HttpMethod>
            label="请求方式"
            value={draft.request.method}
            options={METHOD_OPTIONS}
            onValueChange={(method) => patchRequest({ method })}
          />

          <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 10 }}>
            <View style={{ gap: 4 }}>
              <Text style={labelStyle}>网关接口地址</Text>
              <TextInput
                value={draft.request.endpoint}
                onChangeText={(endpoint) => patchRequest({ endpoint })}
                placeholder="https://openrouter.ai/api/v1/key"
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={inputStyle}
              />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 2 }}>
                <Text style={hintStyle}>快捷占位符：</Text>
                {["{{today}}", "{{tomorrow}}", "{{monthStart}}", "{{monthEnd}}"].map((token) => (
                  <Pressable
                    key={token}
                    accessibilityRole="button"
                    onPress={() => patchRequest({ endpoint: `${draft.request.endpoint}${token}` })}
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 2,
                      borderRadius: 5,
                      backgroundColor: theme.colors.surface2,
                    }}
                  >
                    <Text style={{ fontSize: 11, color: theme.colors.accent }}>{token}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          </View>

          <SettingsSelect<AuthType>
            label="密钥鉴权方式"
            value={draft.request.authType}
            options={AUTH_OPTIONS}
            onValueChange={(authType) => patchRequest({ authType })}
          />

          <View style={{ padding: 14, gap: 12 }}>
            {draft.request.authType === "header" || draft.request.authType === "query" ? (
              <View style={{ gap: 4 }}>
                <Text style={labelStyle}>
                  {draft.request.authType === "header" ? "鉴权请求头名称" : "Query 参数名称"}
                </Text>
                <TextInput
                  value={draft.request.authParamName}
                  onChangeText={(authParamName) => patchRequest({ authParamName })}
                  placeholder={draft.request.authType === "header" ? "x-api-key" : "api_key"}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                  style={inputStyle}
                />
              </View>
            ) : null}

            {draft.request.authType !== "none" ? (
              <View style={{ gap: 6 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <Text style={labelStyle}>API Key / 访问令牌（仅加密权限存储于宿主本地 0600 文件）</Text>
                  <Pressable accessibilityRole="button" onPress={() => setShowKey((prev) => !prev)}>
                    <Text style={{ fontSize: 11, color: theme.colors.accent }}>
                      {showKey ? "隐藏输入" : "显示输入"}
                    </Text>
                  </Pressable>
                </View>

                {hasSavedKey && draft.keepExistingKey && !draft.request.apiKey ? (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 8,
                      backgroundColor: theme.colors.surface2,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                    }}
                  >
                    <Text style={{ fontSize: 12, color: theme.colors.foreground }}>
                      已保存密钥：{savedKeyPreview}（留空将保持不变）
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        patchDraft({ keepExistingKey: false });
                        patchRequest({ apiKey: "" });
                      }}
                    >
                      <Text style={{ fontSize: 11, color: theme.colors.statusDanger }}>清除密钥</Text>
                    </Pressable>
                  </View>
                ) : null}

                <TextInput
                  value={draft.request.apiKey}
                  onChangeText={(apiKey) => {
                    patchRequest({ apiKey });
                    if (apiKey.trim()) patchDraft({ keepExistingKey: false });
                  }}
                  secureTextEntry={!showKey}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder={
                    hasSavedKey && draft.keepExistingKey
                      ? "输入新密钥以覆盖已保存的密钥…"
                      : "粘贴 API Key / Token…"
                  }
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={inputStyle}
                />
              </View>
            ) : null}

            {/* Custom Headers */}
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={labelStyle}>自定义请求头（可选，值支持 {"{{key}}"} 占位符）</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={addHeader}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                  }}
                >
                  <Text style={{ fontSize: 11, color: theme.colors.foreground }}>+ 添加请求头</Text>
                </Pressable>
              </View>

              {draft.request.headers.map((header, index) => (
                <View key={index} style={{ flexDirection: compact ? "column" : "row", gap: 6, alignItems: compact ? "stretch" : "center" }}>
                  <TextInput
                    value={header.name}
                    onChangeText={(name) => updateHeader(index, { name })}
                    placeholder="Header 名（如 New-Api-User）"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    style={[inputStyle, { flex: 1 }]}
                  />
                  <TextInput
                    value={header.value}
                    onChangeText={(value) => updateHeader(index, { value })}
                    placeholder="Header 值"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    style={[inputStyle, { flex: 1.4 }]}
                  />
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => removeHeader(index)}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 7,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      alignSelf: compact ? "flex-end" : "center",
                    }}
                  >
                    <Text style={{ fontSize: 11, color: theme.colors.statusDanger }}>移除</Text>
                  </Pressable>
                </View>
              ))}
            </View>

            {draft.request.method === "POST" ? (
              <View style={{ gap: 4 }}>
                <Text style={labelStyle}>POST 请求体（JSON）</Text>
                <TextInput
                  value={draft.request.body}
                  onChangeText={(body) => patchRequest({ body })}
                  multiline
                  numberOfLines={4}
                  placeholder='{ "range": "month" }'
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={[inputStyle, { minHeight: 72, fontFamily: "monospace", textAlignVertical: "top" }]}
                />
              </View>
            ) : null}

            <View style={{ flexDirection: compact ? "column" : "row", gap: 10 }}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={labelStyle}>超时时间（毫秒，1000–18000）</Text>
                <TextInput
                  value={String(draft.request.timeoutMs)}
                  onChangeText={(text) => {
                    const parsed = Number.parseInt(text, 10);
                    if (Number.isFinite(parsed)) {
                      patchRequest({ timeoutMs: Math.min(18000, Math.max(1000, parsed)) });
                    }
                  }}
                  keyboardType="numeric"
                  style={inputStyle}
                />
              </View>
            </View>
          </View>

          <SettingsSwitch
            label="高级：启用附加第二请求（res2）"
            hint="适用于需联合查询两个接口的中转站（例如先查 subscription 总额度，再查 usage 当月消耗），第二个响应通过 res2.xxx 访问。"
            value={draft.request.secondary.enabled}
            onValueChange={(enabled) =>
              patchRequest({ secondary: { ...draft.request.secondary, enabled } })
            }
          />

          {draft.request.secondary.enabled ? (
            <View style={{ padding: 14, gap: 10 }}>
              <SettingsSelect<HttpMethod>
                label="附加请求方式"
                value={draft.request.secondary.method}
                options={METHOD_OPTIONS}
                onValueChange={(method) =>
                  patchRequest({ secondary: { ...draft.request.secondary, method } })
                }
              />
              <View style={{ gap: 4 }}>
                <Text style={labelStyle}>附加接口地址（复用同一鉴权配置与请求头）</Text>
                <TextInput
                  value={draft.request.secondary.endpoint}
                  onChangeText={(endpoint) =>
                    patchRequest({ secondary: { ...draft.request.secondary, endpoint } })
                  }
                  placeholder="https://your-relay.example.com/v1/dashboard/billing/usage?start_date={{monthStart}}&end_date={{tomorrow}}"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                  style={inputStyle}
                />
              </View>
              {draft.request.secondary.method === "POST" ? (
                <View style={{ gap: 4 }}>
                  <Text style={labelStyle}>附加请求 Body</Text>
                  <TextInput
                    value={draft.request.secondary.body}
                    onChangeText={(body) =>
                      patchRequest({ secondary: { ...draft.request.secondary, body } })
                    }
                    multiline
                    numberOfLines={3}
                    style={[inputStyle, { minHeight: 60, fontFamily: "monospace" }]}
                  />
                </View>
              ) : null}
            </View>
          ) : null}
        </SettingsCard>
      </SettingsSection>

      {/* Section 3: Live Test, Field Explorer & Live Card Preview */}
      <SettingsSection title="3. 实时探测、字段拾取与卡片预览">
        <SettingsCard>
          <View style={{ padding: 14, gap: 12 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <View style={{ flexDirection: "row", gap: 6 }}>
                {(["live", "mock"] as const).map((tab) => {
                  const active = debugTab === tab;
                  return (
                    <Pressable
                      key={tab}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: active }}
                      onPress={() => setDebugTab(tab)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: active ? theme.colors.accent : theme.colors.border,
                        backgroundColor: active ? theme.colors.surface2 : theme.colors.surface0,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: active ? "600" : "400",
                          color: active ? theme.colors.accent : theme.colors.foreground,
                        }}
                      >
                        {tab === "live" ? "真实请求测试" : "样例 JSON 离线调试"}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Pressable
                accessibilityRole="button"
                disabled={testing}
                onPress={() => void handleRunTest()}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderRadius: 8,
                  backgroundColor: theme.colors.accent,
                  opacity: testing ? 0.6 : 1,
                }}
              >
                <Icon name="Play" size={13} color={theme.colors.accentForeground} />
                <Text style={{ fontSize: 12, fontWeight: "600", color: theme.colors.accentForeground }}>
                  {testing ? "执行中…" : debugTab === "live" ? "测试连接并探测字段" : "校验样例并刷新预览"}
                </Text>
              </Pressable>
            </View>

            {debugTab === "mock" ? (
              <View style={{ gap: 8 }}>
                <Text style={hintStyle}>
                  粘贴一段网关返回的 JSON 样例，无需发出网络请求即可即时调试下方公式、重置时间与 Paseo 卡片预览。
                </Text>
                <TextInput
                  value={mockJson}
                  onChangeText={setMockJson}
                  multiline
                  numberOfLines={6}
                  placeholder='{ "data": { "usage": 12.5, "limit": 50 } }'
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={[inputStyle, { minHeight: 110, fontFamily: "monospace", fontSize: 12, textAlignVertical: "top" }]}
                />
                {draft.request.secondary.enabled ? (
                  <View style={{ gap: 4 }}>
                    <Text style={labelStyle}>附加响应样例 JSON（res2）</Text>
                    <TextInput
                      value={mockJson2}
                      onChangeText={setMockJson2}
                      multiline
                      numberOfLines={4}
                      placeholder='{ "total_usage": 3420 }'
                      placeholderTextColor={theme.colors.foregroundMuted}
                      style={[inputStyle, { minHeight: 76, fontFamily: "monospace", fontSize: 12, textAlignVertical: "top" }]}
                    />
                  </View>
                ) : null}
              </View>
            ) : null}

            {testResult && !testResult.ok && testResult.error ? (
              <View
                style={{
                  padding: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.statusDanger,
                  backgroundColor: theme.colors.surface0,
                }}
              >
                <Text style={{ fontSize: 12, color: theme.colors.statusDanger }}>
                  {testResult.error}
                </Text>
              </View>
            ) : null}

            {liveEvaluation ? (
              <View style={{ gap: 10 }}>
                <Text style={{ fontSize: 11, color: theme.colors.statusSuccess }}>
                  预览来源：{previewPayload?.source}（修改下方公式时实时更新）
                </Text>
                <UsagePreviewCard
                  name={draft.name}
                  icon={draft.icon}
                  report={liveEvaluation.report}
                  accountLabel={liveEvaluation.accountLabel}
                  theme={theme}
                />
                {liveEvaluation.diagnostics.length > 0 ? (
                  <View
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: theme.colors.statusWarning,
                      backgroundColor: theme.colors.surface0,
                      gap: 4,
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: "600", color: theme.colors.statusWarning }}>
                      计算诊断提示
                    </Text>
                    {liveEvaluation.diagnostics.map((diag, idx) => (
                      <Text key={idx} style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                        • {diag}
                      </Text>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : (
              <Text style={hintStyle}>
                点击「测试连接并探测字段」或切换到「样例 JSON 离线调试」后，将在此实时呈现 Paseo 原生用量卡片效果与可点选字段列表。
              </Text>
            )}

            {previewPayload && previewPayload.fields.length > 0 ? (
              <View
                style={{
                  borderTopWidth: 1,
                  borderTopColor: theme.colors.border,
                  paddingTop: 10,
                  gap: 8,
                }}
              >
                <Text style={labelStyle}>响应字段拾取器（一键填入或复制）</Text>
                <JsonFieldExplorer
                  fields={previewPayload.fields}
                  activeTargetLabel={activeTargetLabel}
                  onInsertPath={insertFieldPath}
                  theme={theme}
                />
              </View>
            ) : null}

            <View style={{ flexDirection: "row", gap: 14, flexWrap: "wrap" }}>
              <Pressable accessibilityRole="button" onPress={() => setShowFormulaDocs((prev) => !prev)}>
                <Text style={{ fontSize: 12, color: theme.colors.accent }}>
                  {showFormulaDocs ? "收起公式语法速查" : "查看公式语法与内置函数速查"}
                </Text>
              </Pressable>
              {testResult?.rawPreview ? (
                <Pressable accessibilityRole="button" onPress={() => setShowRawJson((prev) => !prev)}>
                  <Text style={{ fontSize: 12, color: theme.colors.accent }}>
                    {showRawJson ? "收起原始响应 JSON" : "查看原始响应 JSON"}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {showFormulaDocs ? (
              <View
                style={{
                  padding: 10,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface0,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  gap: 6,
                }}
              >
                {FORMULA_HELPER_DOCS.map((doc) => (
                  <View key={doc.syntax} style={{ flexDirection: compact ? "column" : "row", gap: 6 }}>
                    <Text style={{ fontSize: 11, fontFamily: "monospace", color: theme.colors.accent, minWidth: 180 }}>
                      {doc.syntax}
                    </Text>
                    <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted, flex: 1 }}>
                      {doc.description}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            {showRawJson && testResult?.rawPreview ? (
              <View
                style={{
                  padding: 10,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface0,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <Text style={{ fontSize: 11, fontFamily: "monospace", color: theme.colors.foregroundMuted }}>
                  {testResult.rawPreview}
                </Text>
              </View>
            ) : null}
          </View>
        </SettingsCard>
      </SettingsSection>

      {/* Section 4: Progress Windows */}
      <SettingsSection
        title={`4. 用量进度条（${draft.windows.length}/${MAX_WINDOWS}）`}
        trailing={
          <Pressable
            accessibilityRole="button"
            disabled={draft.windows.length >= MAX_WINDOWS}
            onPress={addWindow}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              opacity: draft.windows.length >= MAX_WINDOWS ? 0.5 : 1,
            }}
          >
            <Text style={{ fontSize: 12, color: theme.colors.foreground }}>+ 添加进度条</Text>
          </Pressable>
        }
      >
        <SettingsCard>
          {draft.windows.length === 0 ? (
            <View style={{ padding: 14 }}>
              <Text style={hintStyle}>
                暂无进度条窗口。适合有明确上限或周期配额的接口（如月度预算、5 小时窗口），可点击右上角添加；如只监控纯余额（如 DeepSeek），可跳过本节直接配置下方余额显示。
              </Text>
            </View>
          ) : (
            <View style={{ padding: 14, gap: 14 }}>
              {draft.windows.map((win, index) => (
                <View
                  key={`${win.id}:${index}`}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    gap: 10,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ fontSize: 13, fontWeight: "600", color: theme.colors.foreground }}>
                      进度条 #{index + 1}：{win.label || win.id}
                    </Text>
                    <Pressable accessibilityRole="button" onPress={() => removeWindow(index)}>
                      <Text style={{ fontSize: 12, color: theme.colors.statusDanger }}>删除</Text>
                    </Pressable>
                  </View>

                  <View style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
                    <View style={{ flex: 1.2, gap: 4 }}>
                      <Text style={labelStyle}>显示名称</Text>
                      <TextInput
                        value={win.label}
                        onChangeText={(label) => updateWindow(index, { label })}
                        placeholder="例如：本月额度"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={inputStyle}
                      />
                    </View>
                    <View style={{ flex: 0.8, gap: 4 }}>
                      <Text style={labelStyle}>短标签（侧边栏胶囊）</Text>
                      <TextInput
                        value={win.shortLabel}
                        onChangeText={(shortLabel) => updateWindow(index, { shortLabel })}
                        placeholder="如 5h / 月"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={inputStyle}
                      />
                    </View>
                    <View style={{ flex: 0.9, gap: 4 }}>
                      <Text style={labelStyle}>稳定 ID</Text>
                      <TextInput
                        value={win.id}
                        onChangeText={(id) => updateWindow(index, { id: id.trim() })}
                        placeholder="quota"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={inputStyle}
                      />
                    </View>
                  </View>

                  <SettingsSwitch
                    label="默认显示在侧边栏用量摘要"
                    value={win.summary}
                    onValueChange={(summary) => updateWindow(index, { summary })}
                  />

                  <SettingsSelect<WindowCalcMode>
                    label="百分比计算方式"
                    value={win.mode}
                    options={WINDOW_MODE_OPTIONS}
                    onValueChange={(mode) => updateWindow(index, { mode })}
                  />

                  {win.mode === "used_limit" ? (
                    <View style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={labelStyle}>已用量公式</Text>
                        <TextInput
                          value={win.usedFormula}
                          onFocus={() => setActiveTarget({ kind: "window", index, field: "usedFormula" })}
                          onChangeText={(usedFormula) => updateWindow(index, { usedFormula })}
                          placeholder="例如：data.usage"
                          placeholderTextColor={theme.colors.foregroundMuted}
                          style={inputStyle}
                        />
                        {formulaHintError(win.usedFormula) ? (
                          <Text style={{ fontSize: 11, color: theme.colors.statusDanger }}>
                            {formulaHintError(win.usedFormula)}
                          </Text>
                        ) : null}
                      </View>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={labelStyle}>总额度公式</Text>
                        <TextInput
                          value={win.limitFormula}
                          onFocus={() => setActiveTarget({ kind: "window", index, field: "limitFormula" })}
                          onChangeText={(limitFormula) => updateWindow(index, { limitFormula })}
                          placeholder="例如：data.limit"
                          placeholderTextColor={theme.colors.foregroundMuted}
                          style={inputStyle}
                        />
                        {formulaHintError(win.limitFormula) ? (
                          <Text style={{ fontSize: 11, color: theme.colors.statusDanger }}>
                            {formulaHintError(win.limitFormula)}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  ) : null}

                  {win.mode === "remaining_limit" ? (
                    <View style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={labelStyle}>剩余量公式</Text>
                        <TextInput
                          value={win.remainingFormula}
                          onFocus={() => setActiveTarget({ kind: "window", index, field: "remainingFormula" })}
                          onChangeText={(remainingFormula) => updateWindow(index, { remainingFormula })}
                          placeholder="例如：data.limit_remaining"
                          placeholderTextColor={theme.colors.foregroundMuted}
                          style={inputStyle}
                        />
                      </View>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={labelStyle}>总额度公式</Text>
                        <TextInput
                          value={win.limitFormula}
                          onFocus={() => setActiveTarget({ kind: "window", index, field: "limitFormula" })}
                          onChangeText={(limitFormula) => updateWindow(index, { limitFormula })}
                          placeholder="例如：data.limit"
                          placeholderTextColor={theme.colors.foregroundMuted}
                          style={inputStyle}
                        />
                      </View>
                    </View>
                  ) : null}

                  {win.mode === "direct_pct" || win.mode === "formula" ? (
                    <View style={{ gap: 8 }}>
                      <View style={{ gap: 4 }}>
                        <Text style={labelStyle}>
                          {win.mode === "direct_pct" ? "百分比字段 / 公式" : "自定义百分比公式（返回 0~100）"}
                        </Text>
                        <TextInput
                          value={win.pctFormula}
                          onFocus={() => setActiveTarget({ kind: "window", index, field: "pctFormula" })}
                          onChangeText={(pctFormula) => updateWindow(index, { pctFormula })}
                          placeholder={
                            win.mode === "direct_pct"
                              ? "例如：data.used_percent"
                              : "例如：pct(data.used, data.limit)"
                          }
                          placeholderTextColor={theme.colors.foregroundMuted}
                          style={inputStyle}
                        />
                        {formulaHintError(win.pctFormula) ? (
                          <Text style={{ fontSize: 11, color: theme.colors.statusDanger }}>
                            {formulaHintError(win.pctFormula)}
                          </Text>
                        ) : null}
                      </View>
                      {win.mode === "direct_pct" ? (
                        <SettingsSelect<PctScale>
                          label="百分比量纲"
                          value={win.pctScale}
                          options={PCT_SCALE_OPTIONS}
                          onValueChange={(pctScale) => updateWindow(index, { pctScale })}
                        />
                      ) : null}
                    </View>
                  ) : null}

                  <ResetRuleEditor
                    rule={win.reset}
                    onChange={(reset) => updateWindow(index, { reset })}
                    previewCtx={previewPayload?.ctx ?? null}
                    onFocusFormula={() => setActiveTarget({ kind: "window", index, field: "reset" })}
                    theme={theme}
                    compact={compact}
                  />
                </View>
              ))}
            </View>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* Section 5: Balances */}
      <SettingsSection
        title={`5. 数值余额显示（${draft.balances.length}/${MAX_BALANCES}）`}
        trailing={
          <Pressable
            accessibilityRole="button"
            disabled={draft.balances.length >= MAX_BALANCES}
            onPress={addBalance}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              opacity: draft.balances.length >= MAX_BALANCES ? 0.5 : 1,
            }}
          >
            <Text style={{ fontSize: 12, color: theme.colors.foreground }}>+ 添加余额项</Text>
          </Pressable>
        }
      >
        <SettingsCard>
          {draft.balances.length === 0 ? (
            <View style={{ padding: 14 }}>
              <Text style={hintStyle}>
                暂无数值余额项。可展示如「$12.45 / $50.00」或「剩余 42.68 credits」，按需点击右上角添加。
              </Text>
            </View>
          ) : (
            <View style={{ padding: 14, gap: 14 }}>
              {draft.balances.map((bal, index) => (
                <View
                  key={`${bal.id}:${index}`}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    gap: 10,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <Text style={{ fontSize: 13, fontWeight: "600", color: theme.colors.foreground }}>
                      余额 #{index + 1}：{bal.label || bal.id}
                    </Text>
                    <Pressable accessibilityRole="button" onPress={() => removeBalance(index)}>
                      <Text style={{ fontSize: 12, color: theme.colors.statusDanger }}>删除</Text>
                    </Pressable>
                  </View>

                  <View style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
                    <View style={{ flex: 1.2, gap: 4 }}>
                      <Text style={labelStyle}>名称</Text>
                      <TextInput
                        value={bal.label}
                        onChangeText={(label) => updateBalance(index, { label })}
                        placeholder="例如：美元余额"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={inputStyle}
                      />
                    </View>
                    <View style={{ flex: 0.8, gap: 4 }}>
                      <Text style={labelStyle}>稳定 ID</Text>
                      <TextInput
                        value={bal.id}
                        onChangeText={(id) => updateBalance(index, { id: id.trim() })}
                        placeholder="balance"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={inputStyle}
                      />
                    </View>
                  </View>

                  <SettingsSelect<BalanceUnit>
                    label="显示单位"
                    value={bal.unit}
                    options={BALANCE_UNIT_OPTIONS}
                    onValueChange={(unit) => updateBalance(index, { unit })}
                  />

                  <View style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={labelStyle}>已用公式（可选）</Text>
                      <TextInput
                        value={bal.usedFormula}
                        onFocus={() => setActiveTarget({ kind: "balance", index, field: "usedFormula" })}
                        onChangeText={(usedFormula) => updateBalance(index, { usedFormula })}
                        placeholder="如 round(data.usage, 2)"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={inputStyle}
                      />
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={labelStyle}>剩余公式（可选）</Text>
                      <TextInput
                        value={bal.remainingFormula}
                        onFocus={() => setActiveTarget({ kind: "balance", index, field: "remainingFormula" })}
                        onChangeText={(remainingFormula) => updateBalance(index, { remainingFormula })}
                        placeholder="如 round(data.remaining, 2)"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={inputStyle}
                      />
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={labelStyle}>总额公式（可选）</Text>
                      <TextInput
                        value={bal.limitFormula}
                        onFocus={() => setActiveTarget({ kind: "balance", index, field: "limitFormula" })}
                        onChangeText={(limitFormula) => updateBalance(index, { limitFormula })}
                        placeholder="如 round(data.limit, 2)"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={inputStyle}
                      />
                    </View>
                  </View>

                  <ResetRuleEditor
                    rule={bal.reset}
                    onChange={(reset) => updateBalance(index, { reset })}
                    previewCtx={previewPayload?.ctx ?? null}
                    onFocusFormula={() => setActiveTarget({ kind: "balance", index, field: "reset" })}
                    theme={theme}
                    compact={compact}
                  />
                </View>
              ))}
            </View>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* Section 6: Additional Details */}
      <SettingsSection
        title={`6. 附加明细行（${draft.details.length}/${MAX_DETAILS}）`}
        trailing={
          <Pressable
            accessibilityRole="button"
            disabled={draft.details.length >= MAX_DETAILS}
            onPress={addDetail}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              opacity: draft.details.length >= MAX_DETAILS ? 0.5 : 1,
            }}
          >
            <Text style={{ fontSize: 12, color: theme.colors.foreground }}>+ 添加明细</Text>
          </Pressable>
        }
      >
        <SettingsCard>
          {draft.details.length === 0 ? (
            <View style={{ padding: 14 }}>
              <Text style={hintStyle}>
                可展示附加只读键值行，例如今日消费、结算币种、赠金余额或累计请求次数。
              </Text>
            </View>
          ) : (
            <View style={{ padding: 14, gap: 10 }}>
              {draft.details.map((det, index) => (
                <View
                  key={`${det.id}:${index}`}
                  style={{
                    flexDirection: compact ? "column" : "row",
                    gap: 8,
                    alignItems: compact ? "stretch" : "flex-end",
                  }}
                >
                  <View style={{ flex: 0.9, gap: 4 }}>
                    <Text style={labelStyle}>标签</Text>
                    <TextInput
                      value={det.label}
                      onChangeText={(label) => updateDetail(index, { label })}
                      placeholder="今日消费"
                      placeholderTextColor={theme.colors.foregroundMuted}
                      style={inputStyle}
                    />
                  </View>
                  <View style={{ flex: 1.5, gap: 4 }}>
                    <Text style={labelStyle}>取值公式</Text>
                    <TextInput
                      value={det.valueFormula}
                      onFocus={() => setActiveTarget({ kind: "detail", index })}
                      onChangeText={(valueFormula) => updateDetail(index, { valueFormula })}
                      placeholder='"$" + format(num(data.usage_daily, 0), 2)'
                      placeholderTextColor={theme.colors.foregroundMuted}
                      style={inputStyle}
                    />
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => removeDetail(index)}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      alignSelf: compact ? "flex-end" : "flex-end",
                    }}
                  >
                    <Text style={{ fontSize: 12, color: theme.colors.statusDanger }}>删除</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* Bottom Save Bar */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "flex-end",
          alignItems: "center",
          gap: 10,
          paddingTop: 6,
        }}
      >
        <Pressable
          accessibilityRole="button"
          onPress={onCancel}
          style={{
            paddingHorizontal: 14,
            paddingVertical: 9,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Text style={{ fontSize: 13, color: theme.colors.foreground }}>取消</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={() => void handleSubmit()}
          style={{
            paddingHorizontal: 18,
            paddingVertical: 9,
            borderRadius: 8,
            backgroundColor: theme.colors.accent,
            opacity: saving ? 0.6 : 1,
          }}
        >
          <Text style={{ fontSize: 13, fontWeight: "600", color: theme.colors.accentForeground }}>
            {saving ? "保存中…" : "保存策略"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
