import { Fragment, useEffect, useRef, useState } from "react";
import { Icon, Modal, ScrollView, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Linking, Pressable, Text, View } from "react-native";
import type { CatalogModel, DiscoveredModel, RuntimeCatalog, RuntimeProvider, SubscriptionAuthState } from "../shared/contracts";
import { isObject, setProperty, stringList, type JsonObject } from "../shared/config";
import { customModels, staleModelPatterns, subscriptionScope, toggleProviderModels } from "../shared/management";
import { Badge, Banner, Button, CodeInput, NativeControlRow, SectionCard, StatusDot } from "./components";
import { API_IDENTITIES, MapFields, ModelAdvanced } from "./entity";
import { Caption, Field, Heading, ListRow, matches, row, type Theme } from "./layout";
import { ProviderBadgeIcon } from "./provider-icon";

export function modelCatalog(document: JsonObject, inventory: CatalogModel[]) {
  return [...new Map([...customModels(document), ...inventory].map((model) => [`${model.provider}/${model.id}`, model])).values()];
}

export const providerEntries = (document: JsonObject) => Object.entries(isObject(document.providers) ? document.providers : {});

export function isOverridesOnlyEntry(entry: unknown): boolean {
  if (!isObject(entry)) return false;
  const keys = Object.keys(entry);
  return keys.length === 1 && keys[0] === "modelOverrides" && isObject(entry.modelOverrides) && Object.keys(entry.modelOverrides).length > 0;
}

export function EnabledModelsBanner({
  theme,
  catalog,
  patterns,
  project,
  disabled,
  onClear,
  onPrune,
}: {
  theme: Theme;
  catalog: RuntimeCatalog | null;
  patterns: string[];
  project: boolean;
  disabled: boolean;
  onClear(): void;
  onPrune(): void;
}) {
  if (!catalog || !catalog.models.length) return null;
  const scope = subscriptionScope(catalog, patterns);
  if (!scope) return null;
  const scoped = patterns.length > 0 && scope.active.size < catalog.models.length;
  const stale = staleModelPatterns(catalog, patterns);
  if (!scoped && stale.length === 0) return null;
  return (
    <Banner
      theme={theme}
      tone={stale.length > 0 ? "warning" : "accent"}
      action={
        <View style={row}>
          {stale.length > 0 && <Button label={`清理失效规则 (${stale.length})`} small theme={theme} disabled={disabled} onPress={onPrune} />}
          {scoped && <Button label="显示全部模型" small theme={theme} disabled={disabled} onPress={onClear} />}
        </View>
      }
    >
      <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
        <Text style={{ fontFamily: "monospace", fontWeight: "600" }}>enabledModels</Text>
        {` · 已启用 ${scope.active.size}/${catalog.models.length}`}
        {stale.length > 0 ? ` · ${stale.length} 条规则未匹配` : ""}
        {project ? "（项目范围）" : ""}
      </Text>
    </Banner>
  );
}

export function ModelDefaults({ theme, project, disabled, settings, global, update, editSource }: {
  theme: Theme; project: boolean; disabled: boolean; settings: JsonObject; global: JsonObject;
  update(key: string, value: unknown): void; editSource: React.ReactNode;
}) {
  const [patterns, setPatterns] = useState(false);
  const [patternInput, setPatternInput] = useState(() => stringList(settings.enabledModels).join(", "));
  const effective = (key: string) => (project ? global[key] : undefined);
  const value = (key: string) => typeof settings[key] === "string" ? String(settings[key]) : "";
  const current = settings.enabledModels;
  const inherited = effective("enabledModels");
  const mode = current === undefined ? "inherit" : stringList(current).length === 0 ? "all" : "selected";
  return (
    <View style={{ gap: 14 }}>
      <Heading title="默认值与模型范围" theme={theme} detail={project ? "项目未设置的字段继承全局配置。" : "配置新会话默认模型、思考等级及 Ctrl+P 模型循环范围。"} />
      <SectionCard theme={theme} title="默认模型与思考等级">
        <View style={row}>
          <View style={{ flex: 1, minWidth: 180 }}>
            <Field label="默认供应商" mono theme={theme} value={value("defaultProvider")} placeholder={typeof effective("defaultProvider") === "string" ? `继承 ${effective("defaultProvider")}` : "由 Pi 选择"} disabled={disabled} onChangeText={(next) => update("defaultProvider", next || undefined)} />
          </View>
          <View style={{ flex: 1, minWidth: 180 }}>
            <Field label="默认模型 ID" mono theme={theme} value={value("defaultModel")} placeholder={typeof effective("defaultModel") === "string" ? `继承 ${effective("defaultModel")}` : "由 Pi 选择"} disabled={disabled} onChangeText={(next) => update("defaultModel", next || undefined)} />
          </View>
        </View>
        <NativeControlRow>
          <SettingsSelect
            label="默认思考等级"
            value={value("defaultThinkingLevel") || "inherit"}
            options={[{ label: project ? `继承全局（${String(global.defaultThinkingLevel ?? "Pi 默认")}）` : "使用 Pi 默认值", value: "inherit" }, ...["off", "minimal", "low", "medium", "high", "xhigh", "max"].map((val) => ({ label: val, value: val }))]}
            disabled={disabled}
            onValueChange={(next) => update("defaultThinkingLevel", next === "inherit" ? undefined : next)}
          />
        </NativeControlRow>
      </SectionCard>
      <SectionCard
        theme={theme}
        title="模型启用范围（enabledModels）"
        subtitle={mode === "selected" ? `已配置 ${stringList(current).length} 条选择规则。` : mode === "inherit" && project && stringList(inherited).length ? `继承全局 · ${stringList(inherited).length} 条规则。` : "当前不限制，展示所有可用模型。"}
      >
        <View style={row}>
          {project && <Button label="继承全局范围" small theme={theme} disabled={disabled || mode === "inherit"} onPress={() => update("enabledModels", undefined)} />}
          <Button label="使用全部可用模型" small theme={theme} disabled={disabled || mode === "all" || (!project && mode === "inherit")} onPress={() => update("enabledModels", project ? [] : undefined)} />
          <Button label={patterns ? "收起匹配规则" : "编辑匹配规则"} small theme={theme} onPress={() => { if (!patterns) setPatternInput(stringList(current).join(", ")); setPatterns(!patterns); }} />
        </View>
        {patterns && (
          <Field
            label="启用模型范围"
            mono
            theme={theme}
            value={patternInput}
            placeholder="provider/model, provider/*, model:high"
            disabled={disabled}
            onChangeText={(next) => {
              setPatternInput(next);
              update("enabledModels", next.trim() ? next.split(",").map((x) => x.trim()).filter(Boolean) : undefined);
            }}
          />
        )}
      </SectionCard>
      {editSource}
    </View>
  );
}

export function ModelsInventory({ theme, hostId, inventory, probeCatalog, project, settings, global, disabled, canProbe, reload, test, changeSettings }: {
  theme: Theme; hostId?: string; inventory: CatalogModel[]; probeCatalog: CatalogModel[] | null; project: boolean; settings: JsonObject; global: JsonObject; disabled: boolean; canProbe: boolean;
  reload(): void; test(model: CatalogModel): void; changeSettings(update: (text: string) => string): void;
}) {
  const [query, setQuery] = useState(""); const [selected, setSelected] = useState<string>();
  const explicit = settings.enabledModels !== undefined;
  const rules = stringList(explicit ? settings.enabledModels : project ? global.enabledModels : undefined);
  const provider = settings.defaultProvider ?? (project ? global.defaultProvider : undefined);
  const defaultModel = settings.defaultModel ?? (project ? global.defaultModel : undefined);
  const visible = inventory.filter((model) => matches(query, model.provider, model.id, model.name));
  const groups = new Map<string, CatalogModel[]>();
  for (const model of visible) {
    const group = groups.get(model.provider);
    if (group) group.push(model); else groups.set(model.provider, [model]);
  }
  const active = visible.find((model) => `${model.provider}/${model.id}` === selected);
  const toggle = (model: CatalogModel) => {
    const name = `${model.provider}/${model.id}`;
    const next = rules.includes(name) ? rules.filter((rule) => rule !== name) : [...rules, name];
    changeSettings((text) => setProperty(text, ["enabledModels"], next));
  };
  return (
    <View style={{ gap: 12 }}>
      <Heading title="全部可用模型" theme={theme} detail={`${inventory.length} 个模型 · ${probeCatalog ? "Pi 运行目录与自定义配置" : "当前仅显示自定义配置"}`} action={<Button label={probeCatalog ? "刷新目录" : "读取 Pi 目录"} icon="RefreshCw" small theme={theme} disabled={!canProbe} onPress={reload} />} />
      <Field label="搜索模型" placeholder="按供应商或模型 ID 搜索" search theme={theme} value={query} onChangeText={setQuery} />
      <Caption theme={theme}>{rules.length ? `${explicit ? "本范围" : "全局"}已配置 ${rules.length} 条规则。` : "当前不限模型。添加规则后，选模列表将按规则筛选。"}</Caption>
      {!visible.length && <Caption theme={theme}>{query ? "没有匹配的模型。" : "暂无可用模型。点击右上角读取目录，或添加供应商。"}</Caption>}
      {active && (
        <SectionCard
          theme={theme}
          leading={<ProviderBadgeIcon providerId={active.provider} hostId={hostId} theme={theme} size={18} framed surface="surface0" />}
          title={`${active.provider}/${active.id}`}
          subtitle={[active.context && `上下文 ${active.context}`, active.maxOutput && `输出 ${active.maxOutput}`, active.reasoning && "思考", active.images && "图片"].filter(Boolean).join(" · ")}
        >
          <View style={row}>
            <Button label="设为默认" small theme={theme} disabled={disabled || (settings.defaultProvider === active.provider && settings.defaultModel === active.id)} onPress={() => changeSettings((text) => setProperty(setProperty(text, ["defaultProvider"], active.provider), ["defaultModel"], active.id))} />
            <Button label={rules.includes(selected!) ? "移除精确规则" : "添加精确规则"} small theme={theme} disabled={disabled} onPress={() => toggle(active)} />
            <Button label="测试模型" icon="Play" small theme={theme} disabled={!canProbe || !probeCatalog?.some((model) => model.provider === active.provider && model.id === active.id)} onPress={() => test(active)} />
          </View>
        </SectionCard>
      )}
      {visible.length > 0 && (
        <ScrollView nestedScrollEnabled style={{ maxHeight: 420, flexGrow: 0 }} contentContainerStyle={{ gap: 2 }} keyboardShouldPersistTaps="handled">
          {Array.from(groups, ([groupName, items]) => (
            <Fragment key={groupName}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 6, paddingTop: 10, paddingBottom: 3 }}>
                <ProviderBadgeIcon providerId={groupName} hostId={hostId} theme={theme} size={14} muted />
                <Caption theme={theme}>{groupName} · {items.length}</Caption>
              </View>
              {items.map((model) => {
                const fullName = `${model.provider}/${model.id}`;
                const badge = [provider === model.provider && defaultModel === model.id ? "默认" : "", rules.includes(fullName) ? "精确" : ""].filter(Boolean).join(" · ") || undefined;
                return <ListRow key={fullName} label={model.id} detail={model.name} badge={badge} badgeTone={badge?.includes("默认") ? "accent" : "muted"} active={fullName === selected} theme={theme} onPress={() => setSelected(fullName)} />;
              })}
            </Fragment>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

export function AddProviderPicker({
  open,
  theme,
  hostId,
  providers,
  onClose,
  onAddCustom,
  onSelectOAuth,
  onSelectApiKey,
}: {
  open: boolean;
  theme: Theme;
  hostId?: string;
  providers: readonly RuntimeProvider[];
  onClose(): void;
  onAddCustom(): void;
  onSelectOAuth(id: string): void;
  onSelectApiKey(id: string): void;
}) {
  const [query, setQuery] = useState("");
  const c = theme.colors;
  const q = query.trim().toLowerCase();
  const showCustom = !q || "custom".includes(q) || "自定义".includes(q) || "openai".includes(q) || "anthropic".includes(q);
  const availableOAuth = providers.filter((p) => p.hasOAuth && !p.oauthConnected && matches(query, p.id, p.name, p.oauthName));
  const availableApiKey = providers.filter((p) => p.hasApiKey && !p.apiKeyConfigured && !p.apiKeyUnresolved && matches(query, p.id, p.name));

  const cardStyle = (pressed: boolean, grid = true) => ({
    ...(grid ? { flexGrow: 1, flexBasis: 200, minWidth: 180 } : { width: "100%" as const }),
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: pressed ? c.accent : c.border,
    backgroundColor: pressed ? c.surface2 : c.surface1,
    gap: 3,
  });

  return (
    <Modal open={open} title="添加模型供应商" onOpenChange={(next) => { if (!next) { setQuery(""); onClose(); } }}>
      <Modal.Content>
        <Field label="搜索供应商" placeholder="按名称或 ID 搜索（如 anthropic、openai、openrouter）" search theme={theme} value={query} onChangeText={setQuery} />
        <ScrollView nestedScrollEnabled style={{ maxHeight: 420 }} contentContainerStyle={{ gap: 14, paddingTop: 4 }} keyboardShouldPersistTaps="handled">
          {showCustom && (
            <View style={{ gap: 6 }}>
              <Caption theme={theme}>自定义端点（models.json）</Caption>
              <Pressable accessibilityRole="button" accessibilityLabel="添加 OpenAI / Anthropic 兼容端点" onPress={() => { setQuery(""); onClose(); onAddCustom(); }} style={({ pressed }) => cardStyle(pressed, false)}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <View
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: c.border,
                      backgroundColor: c.surface0,
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <Icon name="Cpu" size={16} color={c.accent} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>OpenAI / Anthropic 兼容端点</Text>
                    <Caption theme={theme}>自定义 Base URL、API Key、请求头与模型列表</Caption>
                  </View>
                  <Icon name="Plus" size={14} color={c.accent} />
                </View>
              </Pressable>
            </View>
          )}

          {availableOAuth.length > 0 && (
            <View style={{ gap: 6 }}>
              <Caption theme={theme}>OAuth 订阅登录（{availableOAuth.length}）</Caption>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {availableOAuth.map((p) => (
                  <Pressable key={`oauth:${p.id}`} accessibilityRole="button" accessibilityLabel={`连接订阅 ${p.oauthName ?? p.name}`} onPress={() => { setQuery(""); onClose(); onSelectOAuth(p.id); }} style={({ pressed }) => cardStyle(pressed)}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                      <ProviderBadgeIcon providerId={p.id} hostId={hostId} theme={theme} size={18} framed surface="surface0" />
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{p.oauthName ?? p.name}</Text>
                        <Caption theme={theme}>OAuth 订阅</Caption>
                      </View>
                    </View>
                  </Pressable>
                ))}
              </View>
            </View>
          )}

          {availableApiKey.length > 0 && (
            <View style={{ gap: 6 }}>
              <Caption theme={theme}>内置 API Key 供应商（{availableApiKey.length}）</Caption>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {availableApiKey.map((p) => (
                  <Pressable key={`apikey:${p.id}`} accessibilityRole="button" accessibilityLabel={`配置 API Key ${p.name}`} onPress={() => { setQuery(""); onClose(); onSelectApiKey(p.id); }} style={({ pressed }) => cardStyle(pressed)}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                      <ProviderBadgeIcon providerId={p.id} hostId={hostId} theme={theme} size={18} framed surface="surface0" />
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{p.name}</Text>
                        <Caption theme={theme}>{p.id === "llama.cpp" ? "本地路由 URL + 可选密钥" : `${p.modelCount} 个内置模型`}</Caption>
                      </View>
                    </View>
                  </Pressable>
                ))}
              </View>
            </View>
          )}

          {!showCustom && !availableOAuth.length && !availableApiKey.length && (
            <Caption theme={theme}>没有匹配的供应商。</Caption>
          )}
        </ScrollView>
      </Modal.Content>
    </Modal>
  );
}

type AuthReply = { action: "status" | "cancel" | "reply"; id?: number; value?: string };

export function RuntimeProviderDetail({
  theme,
  hostId,
  mode,
  provider,
  catalog,
  modelsDocument,
  patterns,
  defaultProvider,
  defaultModel,
  project,
  blocked,
  canScope,
  canOverride,
  canTest,
  onRefreshProvider,
  onBeginOAuth,
  onInteractOAuth,
  onOAuthComplete,
  setAuthBusy,
  onSaveApiKey,
  onRemoveApiKey,
  onToggleModel,
  onToggleAllModels,
  onMakeDefault,
  onTestModel,
  onChangeOverride,
}: {
  theme: Theme;
  hostId?: string;
  mode: "oauth" | "apikey";
  provider: RuntimeProvider;
  catalog: RuntimeCatalog;
  modelsDocument: JsonObject;
  patterns: string[];
  defaultProvider?: string;
  defaultModel?: string;
  project: boolean;
  blocked: boolean;
  canScope: boolean;
  canOverride: boolean;
  canTest: boolean;
  onRefreshProvider(): void;
  onBeginOAuth(action: "login" | "logout"): Promise<string>;
  onInteractOAuth(token: string, request: AuthReply): Promise<SubscriptionAuthState>;
  onOAuthComplete(): void;
  setAuthBusy(busy: boolean): void;
  onSaveApiKey(apiKey: string, serverUrl?: string): Promise<void>;
  onRemoveApiKey(): Promise<void>;
  onToggleModel(ref: string, enabled: boolean): void;
  onToggleAllModels(enabled: boolean): void;
  onMakeDefault(model: CatalogModel): void;
  onTestModel(model: CatalogModel): void;
  onChangeOverride(model: CatalogModel, key: string, value: unknown): void;
}) {
  const isOAuth = mode === "oauth";
  const isLlama = !isOAuth && provider.id === "llama.cpp";
  const [query, setQuery] = useState("");
  const [selectedRef, setSelectedRef] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [revealKey, setRevealKey] = useState(false);
  const [llamaUrl, setLlamaUrl] = useState("http://127.0.0.1:8080");
  const [keyBusy, setKeyBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);

  // OAuth flow state
  const [auth, setAuth] = useState<{ action: "login" | "logout"; token?: string; state?: SubscriptionAuthState }>();
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const generation = useRef(0);
  const currentToken = useRef<string | undefined>(undefined);
  const replyBusy = useRef(false);
  const actionsRef = useRef({ onInteractOAuth, onOAuthComplete });
  actionsRef.current = { onInteractOAuth, onOAuthComplete };

  function releaseOAuth() {
    generation.current += 1;
    const token = currentToken.current;
    currentToken.current = undefined;
    if (token) void actionsRef.current.onInteractOAuth(token, { action: "cancel" }).catch(() => {});
  }
  useEffect(() => () => releaseOAuth(), []);
  useEffect(() => { setAuthBusy(Boolean(auth)); return () => setAuthBusy(false); }, [auth, setAuthBusy]);

  async function startOAuth(action: "login" | "logout") {
    const runId = ++generation.current;
    setLocalError(null); setReply(""); setAuth({ action });
    try {
      const token = await onBeginOAuth(action);
      if (runId !== generation.current) { void actionsRef.current.onInteractOAuth(token, { action: "cancel" }).catch(() => {}); return; }
      currentToken.current = token;
      setAuth({ action, token, state: { status: "pending" } });
    } catch (e) {
      if (runId === generation.current) { setLocalError(e instanceof Error ? e.message : "启动 OAuth 失败。"); setAuth(undefined); }
    }
  }

  const token = auth?.token;
  const polling = auth?.state?.status === "pending";
  useEffect(() => {
    if (!token || !polling) return;
    const runId = generation.current;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!token || !active || runId !== generation.current) return;
      try {
        if (!replyBusy.current) {
          const state = await actionsRef.current.onInteractOAuth(token, { action: "status" });
          if (!active || runId !== generation.current) return;
          setAuth((prev) => prev?.token === token ? { ...prev, state } : prev);
          if (state.status !== "pending") {
            currentToken.current = undefined;
            if (state.status === "success") { setAuth(undefined); actionsRef.current.onOAuthComplete(); }
            return;
          }
        }
        timer = setTimeout(() => { void poll(); }, 900);
      } catch (e) {
        if (active && runId === generation.current) { releaseOAuth(); setAuth(undefined); setLocalError(e instanceof Error ? e.message : "认证轮询失败。"); }
      }
    }
    timer = setTimeout(() => { void poll(); }, 100);
    return () => { active = false; clearTimeout(timer); };
  }, [token, polling]);

  const prompt = auth?.state?.prompt;
  useEffect(() => { setReply(""); }, [prompt?.id]);

  async function submitOAuthReply() {
    if (!token || !prompt || !reply.trim() || replyBusy.current) return;
    replyBusy.current = true; setSending(true); setLocalError(null);
    const runId = generation.current;
    try { await onInteractOAuth(token, { action: "reply", id: prompt.id, value: reply }); if (runId === generation.current) setReply(""); }
    catch (e) { if (runId === generation.current) setLocalError(e instanceof Error ? e.message : "提交失败。"); }
    finally { replyBusy.current = false; if (runId === generation.current) setSending(false); }
  }

  async function submitApiKey() {
    if (keyBusy) return;
    setKeyBusy(true); setLocalError(null); setLocalNotice(null);
    try {
      await onSaveApiKey(apiKeyInput.trim(), isLlama ? llamaUrl.trim() : undefined);
      setApiKeyInput("");
      setLocalNotice("凭据已保存到 auth.json。");
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "保存 API Key 失败。");
    } finally { setKeyBusy(false); }
  }

  async function deleteApiKey() {
    if (keyBusy) return;
    setKeyBusy(true); setLocalError(null); setLocalNotice(null);
    try {
      await onRemoveApiKey();
      setLocalNotice("已移除保存的 API Key。");
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "移除 API Key 失败。");
    } finally { setKeyBusy(false); }
  }

  const connected = isOAuth ? provider.oauthConnected : provider.apiKeyConfigured;
  const unresolved = !isOAuth && Boolean(provider.apiKeyUnresolved);
  const providerModels = catalog.models.filter((item) => item.provider === provider.id);
  const visibleModels = providerModels.filter((item) => matches(query, item.id, item.name));
  const scope = subscriptionScope(catalog, patterns);
  const enabledCount = scope ? providerModels.filter((m) => scope.active.has(`${m.provider}/${m.id}`)).length : providerModels.length;
  const selectedModel = providerModels.find((item) => `${item.provider}/${item.id}` === selectedRef);
  const providerConfig = isObject(modelsDocument.providers) ? modelsDocument.providers[provider.id] : undefined;
  const overrides = isObject(providerConfig) && isObject(providerConfig.modelOverrides) ? providerConfig.modelOverrides : {};
  const selectedOverride = selectedModel && isObject(overrides[selectedModel.id]) ? overrides[selectedModel.id] as JsonObject : {};

  return (
    <View style={{ gap: 14 }}>
      <Heading
        title={isOAuth ? (provider.oauthName ?? provider.name) : provider.name}
        leading={<ProviderBadgeIcon providerId={provider.id} hostId={hostId} theme={theme} size={20} framed surface="surface1" />}
        theme={theme}
        detail={`${provider.id} · ${isOAuth ? "OAuth 订阅" : "API Key 供应商"}${providerModels.length ? ` · ${enabledCount}/${providerModels.length} 启用` : ""}`}
        action={
          <View style={row}>
            <View style={{ ...row, gap: 5, paddingHorizontal: 6 }}>
              <StatusDot theme={theme} tone={connected ? "success" : unresolved ? "danger" : "muted"} />
              <Caption theme={theme} tone={connected ? "success" : unresolved ? "danger" : "muted"}>
                {connected ? (isOAuth ? "已连接" : "已配置") : unresolved ? "凭据解析失败" : "未连接"}
              </Caption>
            </View>
            {connected && (
              <Button label="刷新目录" icon="RefreshCw" small theme={theme} disabled={blocked || keyBusy} onPress={onRefreshProvider} />
            )}
            {isOAuth ? (
              <>
                <Button label={connected ? "重新登录" : "登录订阅"} icon="LogIn" small primary={!connected} theme={theme} disabled={blocked || project || Boolean(auth)} onPress={() => { void startOAuth("login"); }} />
                {connected && <Button label="断开" icon="LogOut" small danger theme={theme} disabled={blocked || project || Boolean(auth)} onPress={() => setAuth({ action: "logout" })} />}
              </>
            ) : (
              (connected || unresolved) && (
                <Button label={keyBusy ? "移除中…" : "移除密钥"} icon="Trash2" small danger theme={theme} disabled={blocked || project || keyBusy} onPress={() => { void deleteApiKey(); }} />
              )
            )}
          </View>
        }
      />

      {project && <Banner theme={theme}>项目范围可调整模型启用范围；认证登录与上下文覆盖请在全局范围管理。</Banner>}
      {localError && <Banner theme={theme} tone="danger">{localError}</Banner>}
      {localNotice && <Banner theme={theme} tone="accent">{localNotice}</Banner>}

      {!isOAuth && !project && (
        <SectionCard theme={theme} title={isLlama ? "llama.cpp 路由连接" : "API Key 凭据"} subtitle={isLlama ? "配置本地 llama.cpp 服务地址和可选 API Key。" : connected ? "输入新密钥以替换 auth.json 中已保存的凭据。" : `输入 ${provider.name} 的 API Key 后将启用其 ${provider.modelCount} 个内置模型。`}>
          {isLlama && (
            <Field label="路由地址（Server URL）" mono theme={theme} value={llamaUrl} placeholder="http://127.0.0.1:8080" disabled={blocked || keyBusy} onChangeText={setLlamaUrl} />
          )}
          <Field
            label={isLlama ? "API Key（可选）" : "API Key"}
            mono
            theme={theme}
            value={apiKeyInput}
            secret={!revealKey}
            placeholder={connected ? "输入新密钥替换已有凭据…" : "sk-…"}
            disabled={blocked || keyBusy}
            onChangeText={setApiKeyInput}
            onSubmit={() => { if (isLlama ? llamaUrl.trim() : apiKeyInput.trim()) void submitApiKey(); }}
            action={
              <View style={row}>
                <Button label={revealKey ? "隐藏" : "显示"} icon={revealKey ? "EyeOff" : "Eye"} iconOnly small theme={theme} onPress={() => setRevealKey(!revealKey)} />
                <Button label={keyBusy ? "保存中…" : "保存密钥"} primary small theme={theme} disabled={blocked || keyBusy || (isLlama ? !llamaUrl.trim() : !apiKeyInput.trim())} onPress={() => { void submitApiKey(); }} />
              </View>
            }
          />
        </SectionCard>
      )}

      {isOAuth && auth && (
        <SectionCard theme={theme} title={auth.action === "logout" ? "确认退出订阅" : "OAuth 授权进行中"}>
          {auth.action === "logout" && !auth.token && (
            <>
              <Caption theme={theme}>将删除 Pi 保存的 {provider.id} OAuth 登录凭据，其他供应商配置不受影响。</Caption>
              <View style={row}>
                <Button label="取消" small theme={theme} onPress={() => { releaseOAuth(); setAuth(undefined); }} />
                <Button label="确认断开" small danger theme={theme} disabled={sending} onPress={() => { setSending(true); void startOAuth("logout").finally(() => setSending(false)); }} />
              </View>
            </>
          )}
          {auth.action === "login" && !auth.token && <Caption theme={theme}>正在启动 Pi OAuth 登录流程…</Caption>}
          {auth.state?.status === "pending" && (
            <>
              <Caption theme={theme}>{auth.state.url ? "请在浏览器完成授权，完成后返回本页。" : "等待 Pi 提供下一步提示…"}</Caption>
              {auth.state.url && <Button label="打开授权页面" icon="ExternalLink" small primary theme={theme} onPress={() => { const url = auth.state?.url; if (url) void Linking.openURL(url).catch((e: unknown) => setLocalError(e instanceof Error ? e.message : "无法打开链接")); }} />}
              {auth.state.code && <Banner theme={theme} tone="accent">设备代码：{auth.state.code}</Banner>}
              {prompt?.kind === "select" && <SettingsSelect label={prompt.message || "登录方式"} value={reply} options={[{ value: "", label: "请选择" }, ...(prompt.options ?? [])]} onValueChange={setReply} disabled={sending} />}
              {prompt && prompt.kind !== "select" && <Field theme={theme} label={prompt.message || "回调地址或授权码"} value={reply} secret={prompt.kind === "secret"} disabled={sending} onChangeText={setReply} />}
              <View style={row}>
                {prompt && <Button label="提交给 Pi" primary small theme={theme} disabled={!reply.trim() || sending} onPress={() => { void submitOAuthReply(); }} />}
                <Button label="取消登录" small theme={theme} onPress={() => { releaseOAuth(); setAuth(undefined); }} />
              </View>
            </>
          )}
          {auth.state?.status === "failed" && (
            <>
              <Caption theme={theme} tone="danger">Pi 未完成认证，可重试或在终端使用 `pi auth login`。</Caption>
              <Button label="关闭" small theme={theme} onPress={() => { releaseOAuth(); setAuth(undefined); }} />
            </>
          )}
        </SectionCard>
      )}

      {providerModels.length > 0 ? (
        <SectionCard
          theme={theme}
          title={`可用模型（${enabledCount}/${providerModels.length}）`}
          subtitle="勾选启用的模型写入 settings.json 的 enabledModels；点击单行可覆盖上下文窗口或设为默认。"
          action={
            <View style={row}>
              <Button label="全部启用" small theme={theme} disabled={!canScope || !scope || enabledCount === providerModels.length} onPress={() => onToggleAllModels(true)} />
              <Button label="全部停用" small theme={theme} disabled={!canScope || !scope || enabledCount === 0} onPress={() => onToggleAllModels(false)} />
            </View>
          }
        >
          <Field label="筛选模型" placeholder="按模型 ID 或名称筛选" search theme={theme} value={query} onChangeText={setQuery} />

          {selectedModel && (
            <View key={selectedRef} style={{ gap: 10, padding: 12, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0 }}>
              <View style={{ ...row, justifyContent: "space-between" }}>
                <View style={{ flex: 1, minWidth: 120, gap: 2 }}>
                  <Text selectable style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600", fontFamily: "monospace" }}>{selectedModel.id}</Text>
                  <Caption theme={theme}>
                    {[
                      `目录上下文 ${selectedModel.contextWindow.toLocaleString()}`,
                      `最大输出 ${selectedModel.maxOutput}`,
                      selectedModel.reasoning ? "支持思考" : "",
                      selectedModel.images ? "支持图片" : "",
                    ].filter(Boolean).join(" · ")}
                  </Caption>
                </View>
                <View style={row}>
                  <Button
                    label={defaultProvider === selectedModel.provider && defaultModel === selectedModel.id ? "当前默认" : "设为默认"}
                    small
                    active={defaultProvider === selectedModel.provider && defaultModel === selectedModel.id}
                    theme={theme}
                    disabled={!canScope || (defaultProvider === selectedModel.provider && defaultModel === selectedModel.id)}
                    onPress={() => onMakeDefault(selectedModel)}
                  />
                  <Button label="测试" icon="Play" small theme={theme} disabled={!canTest} onPress={() => onTestModel(selectedModel)} />
                </View>
              </View>
              <NativeControlRow>
                <SettingsSwitch
                  label="在模型范围内启用"
                  value={scope?.active.has(selectedRef) ?? false}
                  disabled={!canScope || !scope}
                  onValueChange={(enabled) => onToggleModel(selectedRef, enabled)}
                />
              </NativeControlRow>
              <Field
                label="覆盖上下文窗口（tokens）"
                mono
                value={typeof selectedOverride.contextWindow === "number" ? String(selectedOverride.contextWindow) : ""}
                placeholder={String(selectedModel.contextWindow)}
                theme={theme}
                disabled={!canOverride}
                onChangeText={(text) => {
                  if (!/^\d{0,10}$/.test(text)) return;
                  onChangeOverride(selectedModel, "contextWindow", text ? Number(text) : undefined);
                }}
                action={
                  selectedOverride.contextWindow !== undefined ? (
                    <Button label="恢复默认" small theme={theme} disabled={!canOverride} onPress={() => onChangeOverride(selectedModel, "contextWindow", undefined)} />
                  ) : undefined
                }
              />
              <ModelAdvanced key={selectedRef} model={selectedOverride} theme={theme} disabled={!canOverride} change={(k, v) => onChangeOverride(selectedModel, k, v)} />
            </View>
          )}

          <View style={{ gap: 2 }}>
            {visibleModels.map((model) => {
              const key = `${model.provider}/${model.id}`;
              const isEnabled = scope ? scope.active.has(key) : true;
              const isDef = defaultProvider === model.provider && defaultModel === model.id;
              return (
                <ListRow
                  key={key}
                  theme={theme}
                  label={model.id}
                  detail={[model.name && model.name !== model.id ? model.name : "", `${model.contextWindow.toLocaleString()} ctx`].filter(Boolean).join(" · ")}
                  dotTone={isEnabled ? "success" : "muted"}
                  dimmed={!isEnabled}
                  badge={isDef ? "默认" : model.reasoning ? "T" : undefined}
                  badgeTone={isDef ? "accent" : "muted"}
                  active={selectedRef === key}
                  onPress={() => setSelectedRef(key === selectedRef ? "" : key)}
                />
              );
            })}
            {!visibleModels.length && <Caption theme={theme}>没有匹配的模型。</Caption>}
          </View>
        </SectionCard>
      ) : (
        <Caption theme={theme}>
          {connected ? "当前目录暂无此供应商的模型，可点击右上角「刷新目录」尝试拉取。" : "连接后即可查看并管理此供应商的可用模型。"}
        </Caption>
      )}
    </View>
  );
}

export function CustomProviderDetail({
  theme,
  hostId,
  name,
  entry,
  raw,
  project,
  disabled,
  canRename,
  catalog,
  patterns,
  canScope,
  onRename,
  onChangeEntry,
  onChangeRaw,
  onAddModel,
  onAddDiscovered,
  onDelete,
  onDiscover,
  onToggleProviderScope,
  onOpenSource,
}: {
  theme: Theme;
  hostId?: string;
  name: string;
  entry: JsonObject;
  raw: string;
  project: boolean;
  disabled: boolean;
  canRename: boolean;
  catalog: RuntimeCatalog | null;
  patterns: string[];
  canScope: boolean;
  onRename(nextName: string): void;
  onChangeEntry(next: JsonObject): void;
  onChangeRaw(next: string): void;
  onAddModel(): void;
  onAddDiscovered(models: DiscoveredModel[]): void;
  onDelete(): void;
  onDiscover(input: { baseUrl: string; api?: string; apiKey?: string; headers?: Record<string, string> }): Promise<{ endpoint: string; models: DiscoveredModel[] }>;
  onToggleProviderScope?(enabled: boolean): void;
  onOpenSource: React.ReactNode;
}) {
  const [nameDraft, setNameDraft] = useState(name);
  const [revealKey, setRevealKey] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<{ endpoint: string; models: DiscoveredModel[] } | null>(null);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(() => new Set());

  useEffect(() => { setNameDraft(name); setDiscovered(null); setDiscoverError(null); setPicked(new Set()); }, [name]);

  const set = (key: string, val: unknown) => {
    const next = { ...entry };
    if (val === undefined) delete next[key]; else next[key] = val;
    onChangeEntry(next);
  };
  const api = typeof entry.api === "string" ? entry.api : "";
  const baseUrl = typeof entry.baseUrl === "string" ? entry.baseUrl : "";
  const apiKey = typeof entry.apiKey === "string" ? entry.apiKey : "";
  const displayName = typeof entry.name === "string" ? entry.name : "";
  const existingModels = Array.isArray(entry.models) ? entry.models : [];
  const existingIds = new Set(existingModels.flatMap((m) => isObject(m) && typeof m.id === "string" ? [m.id] : []));

  const scope = catalog ? subscriptionScope(catalog, patterns) : null;
  const runtimeModels = catalog ? catalog.models.filter((m) => m.provider === name) : [];
  const enabledCount = scope && runtimeModels.length ? runtimeModels.filter((m) => scope.active.has(`${m.provider}/${m.id}`)).length : 0;

  async function runDiscover() {
    if (discovering || !baseUrl.trim()) return;
    setDiscovering(true); setDiscoverError(null); setPicked(new Set());
    try {
      const headers = isObject(entry.headers)
        ? Object.fromEntries(Object.entries(entry.headers).filter((pair): pair is [string, string] => typeof pair[1] === "string"))
        : undefined;
      const result = await onDiscover({ baseUrl: baseUrl.trim(), api: api || undefined, apiKey: apiKey || undefined, headers });
      setDiscovered(result);
    } catch (e) {
      setDiscoverError(e instanceof Error ? e.message : "发现模型失败。");
    } finally { setDiscovering(false); }
  }

  const filteredDiscovered = (discovered?.models ?? []).filter((m) => matches(discoverQuery, m.id, m.name));
  const selectableIds = filteredDiscovered.filter((m) => !existingIds.has(m.id)).map((m) => m.id);

  return (
    <View style={{ gap: 14 }}>
      <Heading
        title={displayName || name}
        leading={<ProviderBadgeIcon providerId={name} hostId={hostId} theme={theme} size={20} framed surface="surface1" />}
        theme={theme}
        detail={project ? "自定义供应商属于全局 models.json，请切换到全局范围编辑。" : `${name} · ${existingModels.length} 个模型`}
        action={
          !project ? (
            <View style={row}>
              <Button label="添加模型" icon="Plus" small theme={theme} disabled={disabled} onPress={onAddModel} />
              <Button label="删除供应商" icon="Trash2" small danger theme={theme} disabled={disabled} onPress={onDelete} />
            </View>
          ) : undefined
        }
      />

      {runtimeModels.length > 0 && onToggleProviderScope && scope && (
        <SectionCard theme={theme}>
          <NativeControlRow>
            <SettingsSwitch
              label={`在模型范围内启用此供应商（${enabledCount}/${runtimeModels.length}）`}
              value={enabledCount === runtimeModels.length}
              disabled={!canScope}
              onValueChange={(enabled) => onToggleProviderScope(enabled)}
            />
          </NativeControlRow>
        </SectionCard>
      )}

      <SectionCard theme={theme} title="端点与认证">
        <View style={row}>
          <View style={{ flex: 1, minWidth: 160 }}>
            <Field
              label="供应商 ID"
              mono
              theme={theme}
              value={nameDraft}
              disabled={disabled || project || !canRename}
              onChangeText={setNameDraft}
              action={
                !project && canRename && nameDraft.trim() && nameDraft.trim() !== name ? (
                  <Button label="重命名" small primary theme={theme} onPress={() => onRename(nameDraft.trim())} />
                ) : undefined
              }
            />
          </View>
          <View style={{ flex: 1, minWidth: 160 }}>
            <Field label="显示名称（可选）" theme={theme} value={displayName} placeholder={name} disabled={disabled || project} onChangeText={(next) => set("name", next || undefined)} />
          </View>
        </View>
        <Field label="Base URL" mono theme={theme} value={baseUrl} placeholder="https://api.example.com/v1" disabled={disabled || project} onChangeText={(next) => set("baseUrl", next || undefined)} />
        <Field
          label="API Key / 环境变量名"
          mono
          theme={theme}
          value={apiKey}
          secret={!revealKey}
          placeholder="例如 DEEPSEEK_API_KEY 或直接填写密钥"
          disabled={disabled || project}
          onChangeText={(next) => set("apiKey", next || undefined)}
          action={<Button label={revealKey ? "隐藏" : "显示"} icon={revealKey ? "EyeOff" : "Eye"} iconOnly small theme={theme} onPress={() => setRevealKey(!revealKey)} />}
        />
        <NativeControlRow>
          <SettingsSelect
            label="API 协议"
            value={api}
            disabled={disabled || project}
            options={[{ label: "继承 Pi 内置协议", value: "" }, ...[...new Set([...API_IDENTITIES, ...(api ? [api] : [])])].map((v) => ({ label: v, value: v }))]}
            onValueChange={(next) => set("api", next || undefined)}
          />
        </NativeControlRow>
        <MapFields label="请求头" value={entry.headers} onChange={(next) => set("headers", next)} theme={theme} disabled={disabled || project} secret />
      </SectionCard>

      {!project && (
        <SectionCard
          theme={theme}
          title="从端点发现模型"
          subtitle="请求上游 /models 接口，一键勾选导入模型及其上下文/思考能力。"
          action={
            <Button
              label={discovering ? "发现中…" : "拉取模型列表"}
              icon="Radar"
              small
              primary={!discovered}
              theme={theme}
              disabled={disabled || discovering || !baseUrl.trim()}
              onPress={() => { void runDiscover(); }}
            />
          }
        >
          {discoverError && <Banner theme={theme} tone="danger">{discoverError}</Banner>}
          {discovered && (
            <View style={{ gap: 8 }}>
              <Caption theme={theme} selectable>端点：{discovered.endpoint} · 发现 {discovered.models.length} 个模型</Caption>
              <Field label="筛选发现的模型" placeholder="搜索模型 ID" search theme={theme} value={discoverQuery} onChangeText={setDiscoverQuery} />
              <View style={{ ...row, justifyContent: "space-between" }}>
                <View style={row}>
                  <Button label="全选当前" small theme={theme} disabled={!selectableIds.length} onPress={() => setPicked(new Set(selectableIds))} />
                  <Button label="清空选择" small theme={theme} disabled={!picked.size} onPress={() => setPicked(new Set())} />
                </View>
                <Button
                  label={`添加所选（${picked.size}）`}
                  icon="Plus"
                  small
                  primary
                  theme={theme}
                  disabled={!picked.size}
                  onPress={() => {
                    const toAdd = discovered.models.filter((m) => picked.has(m.id) && !existingIds.has(m.id));
                    if (toAdd.length) onAddDiscovered(toAdd);
                    setPicked(new Set());
                  }}
                />
              </View>
              <ScrollView nestedScrollEnabled style={{ maxHeight: 240 }} contentContainerStyle={{ gap: 2 }}>
                {filteredDiscovered.slice(0, 200).map((m) => {
                  const already = existingIds.has(m.id);
                  const checked = picked.has(m.id);
                  return (
                    <ListRow
                      key={m.id}
                      theme={theme}
                      label={m.id}
                      detail={[m.contextWindow ? `${m.contextWindow.toLocaleString()} ctx` : "", m.reasoning ? "思考" : "", m.input?.includes("image") ? "图片" : ""].filter(Boolean).join(" · ") || undefined}
                      badge={already ? "已添加" : checked ? "已选" : undefined}
                      badgeTone={already ? "muted" : checked ? "accent" : "muted"}
                      active={checked}
                      disabled={already}
                      onPress={() => {
                        setPicked((prev) => {
                          const next = new Set(prev);
                          if (next.has(m.id)) next.delete(m.id); else next.add(m.id);
                          return next;
                        });
                      }}
                    />
                  );
                })}
              </ScrollView>
            </View>
          )}
        </SectionCard>
      )}

      <View style={row}>
        <Button label={showRaw ? "隐藏供应商 JSON" : "编辑供应商 JSON"} icon="Code" small theme={theme} onPress={() => setShowRaw(!showRaw)} />
        {onOpenSource}
      </View>
      {showRaw && <CodeInput text={raw} theme={theme} readOnly={disabled || project} onChangeText={onChangeRaw} />}
    </View>
  );
}

export function CustomModelDetail({
  theme,
  hostId,
  providerName,
  model,
  index,
  total,
  project,
  disabled,
  isDefault,
  canTest,
  onChange,
  onMove,
  onMakeDefault,
  onTest,
  onDelete,
}: {
  theme: Theme;
  hostId?: string;
  providerName: string;
  model: JsonObject;
  index: number;
  total: number;
  project: boolean;
  disabled: boolean;
  isDefault: boolean;
  canTest: boolean;
  onChange(next: JsonObject): void;
  onMove(direction: -1 | 1): void;
  onMakeDefault(): void;
  onTest(): void;
  onDelete(): void;
}) {
  const [costOpen, setCostOpen] = useState(false);
  const locked = disabled || project;
  const set = (key: string, val: unknown) => {
    const next = { ...model };
    if (val === undefined) delete next[key]; else next[key] = val;
    onChange(next);
  };
  const cost = isObject(model.cost) ? model.cost : {};
  const setCost = (key: string, text: string) => {
    if (text && !/^\d*(?:\.\d*)?$/.test(text)) return;
    const nextCost: JsonObject = { ...cost };
    if (!text) delete nextCost[key]; else nextCost[key] = Number(text);
    set("cost", Object.keys(nextCost).length ? nextCost : undefined);
  };
  const id = typeof model.id === "string" ? model.id : "";
  const inputList = stringList(model.input);

  return (
    <View style={{ gap: 14 }}>
      <Heading
        title={id || `未命名模型 #${index + 1}`}
        leading={<ProviderBadgeIcon providerId={providerName} hostId={hostId} theme={theme} size={18} framed surface="surface1" />}
        theme={theme}
        detail={`${providerName}/${id || "..."}`}
        action={
          <View style={row}>
            <Button label={isDefault ? "当前默认" : "设为默认"} small active={isDefault} theme={theme} disabled={disabled || !id || isDefault} onPress={onMakeDefault} />
            <Button label="测试" icon="Play" small theme={theme} disabled={!canTest || !id} onPress={onTest} />
            {!project && (
              <>
                <Button label="上移" icon="ArrowUp" iconOnly small theme={theme} disabled={locked || index === 0} onPress={() => onMove(-1)} />
                <Button label="下移" icon="ArrowDown" iconOnly small theme={theme} disabled={locked || index >= total - 1} onPress={() => onMove(1)} />
                <Button label="删除模型" icon="Trash2" small danger theme={theme} disabled={locked} onPress={onDelete} />
              </>
            )}
          </View>
        }
      />

      <SectionCard theme={theme} title="基本信息与能力">
        <View style={row}>
          <View style={{ flex: 1, minWidth: 160 }}>
            <Field label="模型 ID" mono theme={theme} value={id} disabled={locked} onChangeText={(next) => set("id", next)} />
          </View>
          <View style={{ flex: 1, minWidth: 160 }}>
            <Field label="显示名称（可选）" theme={theme} value={typeof model.name === "string" ? model.name : ""} disabled={locked} onChangeText={(next) => set("name", next || undefined)} />
          </View>
        </View>
        <View style={row}>
          <View style={{ flex: 1, minWidth: 140 }}>
            <Field label="上下文窗口（tokens）" mono theme={theme} value={typeof model.contextWindow === "number" ? String(model.contextWindow) : ""} disabled={locked} onChangeText={(next) => { if (/^\d*$/.test(next)) set("contextWindow", next ? Number(next) : undefined); }} />
          </View>
          <View style={{ flex: 1, minWidth: 140 }}>
            <Field label="最大输出（maxTokens）" mono theme={theme} value={typeof model.maxTokens === "number" ? String(model.maxTokens) : ""} disabled={locked} onChangeText={(next) => { if (/^\d*$/.test(next)) set("maxTokens", next ? Number(next) : undefined); }} />
          </View>
        </View>
        <NativeControlRow>
          <SettingsSwitch label="支持思考推理（reasoning）" value={model.reasoning === true} disabled={locked} onValueChange={(next) => set("reasoning", next)} />
        </NativeControlRow>
        <NativeControlRow>
          <SettingsSwitch
            label="支持图片输入（image）"
            value={inputList.includes("image")}
            disabled={locked}
            onValueChange={(next) => set("input", next ? [...new Set(["text", ...inputList, "image"])] : inputList.filter((part) => part !== "image"))}
          />
        </NativeControlRow>
      </SectionCard>

      <View style={row}>
        <Button label={costOpen ? "收起费率设置" : "费率设置（$/1M tokens）"} icon="Coins" small theme={theme} onPress={() => setCostOpen(!costOpen)} />
      </View>
      {costOpen && (
        <SectionCard theme={theme} title="Token 费率（USD / 1M tokens）">
          <View style={row}>
            {([["输入 (input)", "input"], ["输出 (output)", "output"], ["缓存读取 (cacheRead)", "cacheRead"], ["缓存写入 (cacheWrite)", "cacheWrite"]] as const).map(([label, key]) => (
              <View key={key} style={{ flex: 1, minWidth: 130 }}>
                <Field label={label} mono theme={theme} value={typeof cost[key] === "number" ? String(cost[key]) : ""} disabled={locked} onChangeText={(next) => setCost(key, next)} />
              </View>
            ))}
          </View>
        </SectionCard>
      )}

      <ModelAdvanced model={model} custom theme={theme} disabled={locked} change={set} />
    </View>
  );
}

export { toggleProviderModels };
