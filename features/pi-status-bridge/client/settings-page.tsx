import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import {
  SettingsActionBar,
  SettingsStateGate,
  useDraftSettings,
  type DraftParseResult,
} from "../../../kit/client";
import { listStatuses, type DiscoveredKey } from "../shared/contracts";
import { MAX_ENTRIES_PER_SESSION } from "../shared/protocol";
import {
  findOverlappingKeys,
  normalizeKeyList,
  parseManualKeyInput,
  preferences,
  preferencesSchema,
  type Preferences,
} from "../shared/settings";
import { errorMessage } from "../shared/text";
import { useClientConnection } from "./store";

interface ActionDraft {
  id: number;
  key: string;
  command: string;
}

interface StatusBridgeDraft {
  includeWidgets: boolean;
  hiddenKeys: string[];
  pinnedKeys: string[];
  pendingHiddenInput: string;
  pendingPinnedInput: string;
  actions: ActionDraft[];
}

function toDraft(values: Preferences): StatusBridgeDraft {
  return {
    includeWidgets: values.includeWidgets,
    hiddenKeys: [...values.hiddenKeys],
    pinnedKeys: [...values.pinnedKeys],
    pendingHiddenInput: "",
    pendingPinnedInput: "",
    actions: values.actions.map((action, index) => ({
      id: index,
      key: action.key,
      command: action.command,
    })),
  };
}

function resolveKeyList(structured: readonly string[], pendingManual: string): string[] {
  const extra = pendingManual.trim() ? parseManualKeyInput(pendingManual) : [];
  return normalizeKeyList([...structured, ...extra]);
}

function parseDraft(draft: StatusBridgeDraft): DraftParseResult<Preferences> {
  const parsed = preferencesSchema.safeParse({
    includeWidgets: draft.includeWidgets,
    hiddenKeys: resolveKeyList(draft.hiddenKeys, draft.pendingHiddenInput),
    pinnedKeys: resolveKeyList(draft.pinnedKeys, draft.pendingPinnedInput),
    // Preserve structured action.key verbatim (including valid leading/trailing spaces); only trim command.
    actions: draft.actions.map(({ key, command }) => ({
      key,
      command: command.trim(),
    })),
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  const message = parsed.error.issues
    .map((issue) => issue.message)
    .filter(Boolean)
    .join("；");
  return { ok: false, error: message || "状态桥接配置格式无效，请检查输入项。" };
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function sameDraft(left: StatusBridgeDraft, right: StatusBridgeDraft): boolean {
  return (
    left.includeWidgets === right.includeWidgets &&
    sameStringArray(left.hiddenKeys, right.hiddenKeys) &&
    sameStringArray(left.pinnedKeys, right.pinnedKeys) &&
    left.pendingHiddenInput === right.pendingHiddenInput &&
    left.pendingPinnedInput === right.pendingPinnedInput &&
    left.actions.length === right.actions.length &&
    left.actions.every((action, index) => {
      const other = right.actions[index];
      return other !== undefined && action.key === other.key && action.command === other.command;
    })
  );
}

export function StatusBridgeSettings({ theme, layout }: PluginSurfaceProps) {
  const nextActionIdRef = useRef(1);
  const mountedRef = useRef(true);
  const discoverSeqRef = useRef(0);
  const [hiddenInputEpoch, setHiddenInputEpoch] = useState(0);
  const [pinnedInputEpoch, setPinnedInputEpoch] = useState(0);
  const [listError, setListError] = useState<string | null>(null);

  const [discoveredKeys, setDiscoveredKeys] = useState<readonly DiscoveredKey[]>([]);
  const [discoverState, setDiscoverState] = useState<"idle" | "loading" | "ready" | "disabled" | "error">("idle");
  const [discoverError, setDiscoverError] = useState<string | null>(null);

  const connection = useClientConnection();
  const fetchStatuses = useRpc(listStatuses);

  const controller = useDraftSettings(preferences, {
    toDraft,
    parseDraft,
    isEqual: sameDraft,
    savedMessage: "配置已保存，将通过状态订阅实时推送生效。",
  });

  const committedValues = controller.settings.status === "ready" ? controller.settings.values : null;
  const committedRevision = controller.settings.status === "ready" ? controller.settings.revision : null;

  const loadDiscoveredKeys = useCallback(async () => {
    if (!fetchStatuses) return;
    const seq = ++discoverSeqRef.current;
    setDiscoverState("loading");
    setDiscoverError(null);
    try {
      const snapshot = await fetchStatuses({});
      if (!mountedRef.current || discoverSeqRef.current !== seq) return;
      setDiscoveredKeys(snapshot.discoveredKeys ?? []);
      setDiscoverState("ready");
    } catch (failure) {
      if (!mountedRef.current || discoverSeqRef.current !== seq) return;
      const msg = errorMessage(failure);
      if (/未启用|已停止/.test(msg)) {
        setDiscoveredKeys([]);
        setDiscoverState("disabled");
      } else {
        setDiscoverError(msg);
        setDiscoverState("error");
      }
    }
  }, [fetchStatuses]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Re-fetch discovered keys on initial mount and whenever committed host settings revision advances.
  useEffect(() => {
    void loadDiscoveredKeys();
  }, [loadDiscoveredKeys, committedRevision]);

  const colors = theme.colors;
  const disabled = controller.busy || controller.stale;
  const chipMinHeight = layout.compact ? 44 : 28;
  const compactMinHeight = layout.compact ? 44 : 30;
  const mutedText = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 };

  function addAction(initialKey = "") {
    setListError(null);
    controller.setDraft((current) => {
      if (current.actions.length >= MAX_ENTRIES_PER_SESSION) {
        setListError(`展开命令映射已达上限（最多 ${MAX_ENTRIES_PER_SESSION} 项），请先删除部分条目。`);
        return current;
      }
      const maxId = current.actions.reduce((max, item) => Math.max(max, item.id), -1);
      const id = Math.max(nextActionIdRef.current, maxId + 1);
      nextActionIdRef.current = id + 1;
      return { ...current, actions: [...current.actions, { id, key: initialKey, command: "" }] };
    });
  }

  function updateAction(id: number, patch: Partial<Pick<ActionDraft, "key" | "command">>) {
    setListError(null);
    controller.setDraft((current) => ({
      ...current,
      actions: current.actions.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
  }

  function removeAction(id: number) {
    setListError(null);
    controller.setDraft((current) => ({
      ...current,
      actions: current.actions.filter((item) => item.id !== id),
    }));
  }

  function commitPendingKeys(field: "hiddenKeys" | "pinnedKeys") {
    const label = field === "hiddenKeys" ? "隐藏列表" : "常驻列表";
    const pendingField = field === "hiddenKeys" ? "pendingHiddenInput" : "pendingPinnedInput";
    const currentDraft = controller.draft;
    if (!currentDraft) return;
    const parsed = parseManualKeyInput(currentDraft[pendingField]);
    if (parsed.length === 0) return;
    const merged = normalizeKeyList([...currentDraft[field], ...parsed]);
    if (merged.length > MAX_ENTRIES_PER_SESSION) {
      setListError(
        `${label}最多配置 ${MAX_ENTRIES_PER_SESSION} 项，本次合并将达到 ${merged.length} 项；已保留当前输入，请先移除部分条目。`,
      );
      return;
    }
    setListError(null);
    controller.setDraft((current) => ({
      ...current,
      [field]: normalizeKeyList([...current[field], ...parseManualKeyInput(current[pendingField])]),
      [pendingField]: "",
    }));
    if (field === "hiddenKeys") setHiddenInputEpoch((value) => value + 1);
    else setPinnedInputEpoch((value) => value + 1);
  }

  function removeStructuredKey(field: "hiddenKeys" | "pinnedKeys", key: string) {
    setListError(null);
    controller.setDraft((current) => ({
      ...current,
      [field]: current[field].filter((item) => item !== key),
    }));
  }

  function toggleDiscoveredPin(key: string) {
    const currentDraft = controller.draft;
    if (!currentDraft) return;
    const isPinned = currentDraft.pinnedKeys.includes(key);
    if (!isPinned && currentDraft.pinnedKeys.length >= MAX_ENTRIES_PER_SESSION) {
      setListError(`常驻列表已达上限（最多 ${MAX_ENTRIES_PER_SESSION} 项），请先移除部分条目。`);
      return;
    }
    setListError(null);
    controller.setDraft((current) => {
      if (current.pinnedKeys.includes(key)) {
        return { ...current, pinnedKeys: current.pinnedKeys.filter((item) => item !== key) };
      }
      if (current.pinnedKeys.length >= MAX_ENTRIES_PER_SESSION) return current;
      return {
        ...current,
        hiddenKeys: current.hiddenKeys.filter((item) => item !== key),
        pinnedKeys: normalizeKeyList([...current.pinnedKeys, key]),
      };
    });
  }

  function toggleDiscoveredHide(key: string) {
    const currentDraft = controller.draft;
    if (!currentDraft) return;
    const isHidden = currentDraft.hiddenKeys.includes(key);
    if (!isHidden && currentDraft.hiddenKeys.length >= MAX_ENTRIES_PER_SESSION) {
      setListError(`隐藏列表已达上限（最多 ${MAX_ENTRIES_PER_SESSION} 项），请先移除部分条目。`);
      return;
    }
    setListError(null);
    controller.setDraft((current) => {
      if (current.hiddenKeys.includes(key)) {
        return { ...current, hiddenKeys: current.hiddenKeys.filter((item) => item !== key) };
      }
      if (current.hiddenKeys.length >= MAX_ENTRIES_PER_SESSION) return current;
      return {
        ...current,
        hiddenKeys: normalizeKeyList([...current.hiddenKeys, key]),
      };
    });
  }

  function renderKeyChips(field: "hiddenKeys" | "pinnedKeys", keys: readonly string[], emptyLabel: string) {
    if (keys.length === 0) {
      return <Text style={mutedText}>{emptyLabel}</Text>;
    }
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {keys.map((key) => (
          <View
            key={key}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingLeft: 10,
              paddingRight: 4,
              minHeight: chipMinHeight,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              maxWidth: "100%",
            }}
          >
            <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 12, flexShrink: 1 }}>
              {key}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`移除${field === "hiddenKeys" ? "隐藏" : "常驻"} key ${key}`}
              disabled={disabled}
              onPress={() => removeStructuredKey(field, key)}
              style={{
                width: layout.compact ? 36 : 22,
                height: layout.compact ? 36 : 22,
                borderRadius: 999,
                alignItems: "center",
                justifyContent: "center",
                opacity: disabled ? 0.45 : 1,
              }}
            >
              <Icon name="X" size={12} color={colors.foregroundMuted} />
            </Pressable>
          </View>
        ))}
      </View>
    );
  }

  return (
    <View style={{ gap: layout.compact ? 14 : 18, backgroundColor: colors.surface0 }}>
      {connection.status === "error" ? (
        <SettingsCard testID="pi-status-settings-connection-error">
          <SettingsRow
            label="Pi 状态实时订阅已断开"
            hint={connection.error ?? "当前未能接收实时状态推送，请重新连接。"}
          />
          {connection.retry ? (
            <SettingsAction
              testID="pi-status-settings-reconnect-sub"
              label="恢复实时状态订阅"
              actionLabel="重新连接订阅"
              onPress={connection.retry}
            />
          ) : null}
        </SettingsCard>
      ) : null}

      <SettingsStateGate
        controller={controller}
        loadingLabel="正在读取显示与命令设置…"
        errorLabel="无法读取状态桥接配置"
        invalidResetLabel="显式恢复默认显示与空命令映射"
      >
        {(draft) => {
          const effectiveHidden = resolveKeyList(draft.hiddenKeys, draft.pendingHiddenInput);
          const effectivePinned = resolveKeyList(draft.pinnedKeys, draft.pendingPinnedInput);
          const overlapping = findOverlappingKeys(effectiveHidden, effectivePinned);
          // Match exact structured key without trimming so keys with leading/trailing spaces stay lossless.
          const mappedActionKeys = new Set(draft.actions.map((action) => action.key).filter(Boolean));
          const committedHiddenSet = new Set(committedValues?.hiddenKeys ?? []);
          const effectiveHiddenSet = new Set(effectiveHidden);
          const committedIncludeWidgets = committedValues?.includeWidgets ?? true;

          return (
            <>
              {listError ? (
                <Text
                  testID="pi-status-list-error"
                  accessibilityRole="alert"
                  style={{ color: colors.statusDanger, fontSize: 13, lineHeight: 19 }}
                >
                  {listError}
                </Text>
              ) : null}

              <SettingsSection title="桥接内容">
                <SettingsCard>
                  <SettingsSwitch
                    testID="pi-status-include-widgets"
                    label="桥接 Pi 小组件（setWidget）"
                    hint="同时捕获 Pi 扩展通过 RPC setWidget 发布的文本块（如 pi-web-access、plannotator 进度）；关闭后仅展示 setStatus。"
                    value={draft.includeWidgets}
                    disabled={disabled}
                    onValueChange={(includeWidgets) => controller.patchDraft({ includeWidgets })}
                  />
                </SettingsCard>
              </SettingsSection>

              <SettingsSection
                title="已发现的状态与小组件"
                trailing={
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="刷新已发现的状态 key"
                    disabled={discoverState === "loading"}
                    onPress={() => {
                      void loadDiscoveredKeys();
                    }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      minHeight: layout.compact ? 44 : 28,
                      paddingHorizontal: 8,
                      opacity: discoverState === "loading" ? 0.5 : 1,
                    }}
                  >
                    <Icon name="RefreshCw" size={12} color={colors.accent} />
                    <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "500" }}>
                      {discoverState === "loading" ? "刷新中…" : "刷新"}
                    </Text>
                  </Pressable>
                }
              >
                <SettingsCard testID="pi-status-discovered-keys">
                  {discoverState === "disabled" ? (
                    <SettingsRow
                      label="功能当前未启用"
                      hint="启用并重载 Zeonest、打开 Pi 会话后，这里会自动展示近期检测到的 key 供一键配置；当前仍可在下方手动预设。"
                    />
                  ) : discoverState === "error" ? (
                    <SettingsRow
                      label="读取已发现 key 失败"
                      hint={discoverError ?? "请稍后点击刷新重试。"}
                    />
                  ) : discoveredKeys.length === 0 ? (
                    <SettingsRow
                      label="暂未检测到 Pi 状态或小组件"
                      hint="当活跃 Pi 会话中的扩展发布 setStatus 或 setWidget 后，对应 key 会出现在这里供快捷设为常驻、隐藏或配置展开命令。"
                    />
                  ) : (
                    <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 8 }}>
                      {discoveredKeys.map((item) => {
                        const isPinned = draft.pinnedKeys.includes(item.key);
                        const isHidden = draft.hiddenKeys.includes(item.key);
                        const hasAction = mappedActionKeys.has(item.key);
                        const omitSample =
                          committedHiddenSet.has(item.key) ||
                          effectiveHiddenSet.has(item.key) ||
                          (item.kind === "widget" && (!committedIncludeWidgets || !draft.includeWidgets));
                        const visibleSample = omitSample ? "" : item.sampleText;
                        return (
                          <View
                            key={`${item.kind}:${item.key}`}
                            style={{
                              gap: 8,
                              padding: 10,
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: colors.border,
                              backgroundColor: colors.surface0,
                            }}
                          >
                            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
                                <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13, fontWeight: "600", flexShrink: 1 }}>
                                  {item.key}
                                </Text>
                                <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, backgroundColor: colors.surface2 }}>
                                  <Text style={{ color: colors.foregroundMuted, fontSize: 10 }}>
                                    {item.kind === "widget" ? "小组件" : "状态"}
                                  </Text>
                                </View>
                                {item.activeSessions > 0 ? (
                                  <Text style={{ color: colors.statusSuccess, fontSize: 11 }}>
                                    {`${item.activeSessions} 活跃`}
                                  </Text>
                                ) : (
                                  <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>近期</Text>
                                )}
                              </View>
                            </View>

                            {visibleSample ? (
                              <Text numberOfLines={1} style={mutedText}>
                                {visibleSample}
                              </Text>
                            ) : null}

                            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`${isPinned ? "取消常驻" : "设为常驻"} ${item.key}`}
                                disabled={disabled}
                                onPress={() => toggleDiscoveredPin(item.key)}
                                style={{
                                  minHeight: compactMinHeight,
                                  paddingHorizontal: 10,
                                  borderRadius: 6,
                                  borderWidth: 1,
                                  borderColor: isPinned ? colors.accent : colors.border,
                                  backgroundColor: isPinned ? colors.surface2 : colors.surface1,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 5,
                                  opacity: disabled ? 0.45 : 1,
                                }}
                              >
                                <Icon name="Pin" size={12} color={isPinned ? colors.accent : colors.foregroundMuted} />
                                <Text style={{ color: isPinned ? colors.accent : colors.foreground, fontSize: 12, fontWeight: "500" }}>
                                  {isPinned ? "已常驻" : "常驻"}
                                </Text>
                              </Pressable>

                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`${isHidden ? "取消隐藏" : "隐藏"} ${item.key}`}
                                disabled={disabled}
                                onPress={() => toggleDiscoveredHide(item.key)}
                                style={{
                                  minHeight: compactMinHeight,
                                  paddingHorizontal: 10,
                                  borderRadius: 6,
                                  borderWidth: 1,
                                  borderColor: isHidden ? colors.statusWarning : colors.border,
                                  backgroundColor: isHidden ? colors.surface2 : colors.surface1,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 5,
                                  opacity: disabled ? 0.45 : 1,
                                }}
                              >
                                <Icon name="EyeOff" size={12} color={isHidden ? colors.statusWarning : colors.foregroundMuted} />
                                <Text style={{ color: isHidden ? colors.statusWarning : colors.foreground, fontSize: 12, fontWeight: "500" }}>
                                  {isHidden ? "已隐藏" : "隐藏"}
                                </Text>
                              </Pressable>

                              {!hasAction ? (
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel={`为 ${item.key} 添加展开命令`}
                                  disabled={disabled || draft.actions.length >= MAX_ENTRIES_PER_SESSION}
                                  onPress={() => addAction(item.key)}
                                  style={{
                                    minHeight: compactMinHeight,
                                    paddingHorizontal: 10,
                                    borderRadius: 6,
                                    borderWidth: 1,
                                    borderColor: colors.border,
                                    backgroundColor: colors.surface1,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 5,
                                    opacity: disabled ? 0.45 : 1,
                                  }}
                                >
                                  <Icon name="Terminal" size={12} color={colors.foregroundMuted} />
                                  <Text style={{ color: colors.foreground, fontSize: 12 }}>映射命令</Text>
                                </Pressable>
                              ) : null}
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  )}
                </SettingsCard>
              </SettingsSection>

              <SettingsSection title="常驻与隐藏列表">
                <SettingsCard>
                  <SettingsRow
                    label="单独常驻的状态 key"
                    hint="这些 key 脱离汇总胶囊，在输入框上方单独显示首行摘要；点击仍可查看全文。"
                  >
                    <View style={{ paddingTop: 6 }}>
                      {renderKeyChips("pinnedKeys", draft.pinnedKeys, "暂无单独常驻项")}
                    </View>
                  </SettingsRow>
                  <SettingsInput
                    key={`pinnedInput:${controller.epoch}:${pinnedInputEpoch}`}
                    label="添加常驻 key"
                    hint="支持英文逗号、中文逗号或换行分隔批量输入；直接点击底部「保存」也会自动纳入。"
                    placeholder="例如：pi-lens-lsp, plannotator"
                    initialValue={draft.pendingPinnedInput}
                    onChangeText={(pendingPinnedInput) => controller.patchDraft({ pendingPinnedInput })}
                    disabled={disabled}
                  />
                  {draft.pendingPinnedInput.trim().length > 0 ? (
                    <SettingsAction
                      label="加入常驻列表"
                      actionLabel="添加"
                      disabled={disabled}
                      onPress={() => commitPendingKeys("pinnedKeys")}
                    />
                  ) : null}
                </SettingsCard>

                <SettingsCard>
                  <SettingsRow
                    label="隐藏的状态 key"
                    hint="精确匹配，仅在 Paseo 胶囊中隐藏，不影响 Pi 自身运行；可在浮层底栏一键恢复显示。"
                  >
                    <View style={{ paddingTop: 6 }}>
                      {renderKeyChips("hiddenKeys", draft.hiddenKeys, "暂无隐藏项")}
                    </View>
                  </SettingsRow>
                  <SettingsInput
                    key={`hiddenInput:${controller.epoch}:${hiddenInputEpoch}`}
                    label="添加隐藏 key"
                    hint="支持英文逗号、中文逗号或换行分隔批量输入；含逗号等特殊字符的已有 key 会原样保留。"
                    placeholder="例如：goal-interrupt"
                    initialValue={draft.pendingHiddenInput}
                    onChangeText={(pendingHiddenInput) => controller.patchDraft({ pendingHiddenInput })}
                    disabled={disabled}
                  />
                  {draft.pendingHiddenInput.trim().length > 0 ? (
                    <SettingsAction
                      label="加入隐藏列表"
                      actionLabel="添加"
                      disabled={disabled}
                      onPress={() => commitPendingKeys("hiddenKeys")}
                    />
                  ) : null}
                </SettingsCard>

                {overlapping.length > 0 ? (
                  <SettingsCard testID="pi-status-overlap-warning">
                    <SettingsRow
                      label="隐藏与常驻存在重叠"
                      hint={`以下 key 同时位于两张列表，当前将以隐藏为准（恢复显示后会自动恢复常驻）：${overlapping.join("、")}`}
                    />
                  </SettingsCard>
                ) : null}
              </SettingsSection>

              <SettingsSection title="Pi 展开命令">
                <SettingsCard>
                  <SettingsRow
                    label="仅映射可信插件提供的 /命令"
                    hint="将状态 key 映射到单行 /命令 [固定参数]（如 /my-status details），不经 shell、不插值正文。请勿映射提示词模板或技能；执行前会核验会话空闲与命令已加载。"
                  />
                </SettingsCard>
                {draft.actions.map((action, index) => (
                  <SettingsCard key={`${controller.epoch}:${action.id}`}>
                    <SettingsInput
                      label={`状态 key ${index + 1}`}
                      placeholder="例如：pi-lens-lsp"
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
                    disabled={disabled || draft.actions.length >= MAX_ENTRIES_PER_SESSION}
                    onPress={() => addAction()}
                  />
                </SettingsCard>
              </SettingsSection>
            </>
          );
        }}
      </SettingsStateGate>

      <SettingsActionBar
        controller={controller}
        theme={theme}
        layout={layout}
        hint="设置保存后实时推送生效，无需重载插件。"
      />

      <SettingsSection title="运行说明">
        <SettingsCard>
          <SettingsRow
            label="自动预加载接入与空闲重连"
            hint="开启并重载 Zeonest 后，新打开的交互式 Pi 会话会自动通过 NODE_OPTIONS --import 接入，无需修改 provider 配置。已有会话或重载插件后，可在浮层异常卡点击「空闲时重连会话」或手动重开。"
          />
          <SettingsRow
            label="内存级隐私边界"
            hint="状态与小组件仅驻留插件内存并通过本机带令牌回环 HTTP 转发，不落盘、不写入聊天历史、不外发网络；单条上限 65,536 字符、每会话最多 128 项，超限明确告警且绝不静默截断。"
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
