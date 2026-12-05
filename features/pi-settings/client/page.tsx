import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import {
  commitChanges, discardChanges, discoverProviderModels, inventoryModels, listWorkspaces, packageVersion,
  prepareChanges, preparePackage, prepareResource, probeMcp, readResource, readSnapshot, removeApiKey,
  runtimeCatalog, saveApiKey, searchPackages, searchSkills, startSubscription, subscriptionAction, testModel,
  type CatalogModel, type DocumentKind, type PackageRequest, type PackageUpdate, type Preview, type Resource,
  type RuntimeCatalog, type Scope, type Snapshot,
} from "../shared/contracts";
import { effectiveMcp, isObject, parseObject, resourceLoading, setModelInvocation, setProperty, sourceOf, stringList, validateConfig, type JsonObject } from "../shared/config";
import { canCheckPackage, pruneStalePatterns, resolveCodemode, subscriptionScope, toggleProviderModels, toggleSubscriptionModel } from "../shared/management";
import { McpCodeMode } from "./codemode";
import { Badge, Banner, Button, CodeInput, DiffModal, EmptyState, ScopeTag, SectionCard, SegmentedControl, SidebarActionButton, SidebarGroupHeader, StatusDot } from "./components";
import { EntityForm } from "./entity";
import { GeneralSettingsPane } from "./general";
import { Caption, Field, Heading, ListRow, matches, Pane, row, shortenPath } from "./layout";
import { McpAddPane, type McpAddManualDraft } from "./mcp-add";
import { AddProviderPicker, CustomModelDetail, CustomProviderDetail, EnabledModelsBanner, isOverridesOnlyEntry, modelCatalog, ModelDefaults, ModelsInventory, providerEntries, RuntimeProviderDetail } from "./models";
import { ProviderBadgeIcon } from "./provider-icon";
import { matchingResources, PackageDetail, PackageInstall, ReferencePath, ResourceDetail, SkillAddPane } from "./resources";
import { ConfigWarnings } from "./warnings";

type Tab = "general" | "models" | "skills" | "plugins" | "mcp";
const tabs: { value: Tab; label: string; icon: string }[] = [
  { value: "general", label: "常规", icon: "SlidersHorizontal" },
  { value: "models", label: "模型", icon: "Cpu" },
  { value: "skills", label: "技能", icon: "Layers" },
  { value: "plugins", label: "插件", icon: "Plug" },
  { value: "mcp", label: "MCP", icon: "Server" },
];
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "操作失败，请检查连接后重试。";
function objectOrNull(text: string): JsonObject | null { try { return parseObject(text); } catch { return null; } }
const objectOrEmpty = (text: string) => objectOrNull(text) ?? {};
const entityKey = (name: string) => `entity:${name}`;
const customModelKey = (provider: string, index: number) => `cmodel:${provider}:${index}`;
interface TextEditor { title: string; text: string; original: string; kind?: DocumentKind; resource?: Resource; revision: string }
interface EntityDraft { kind: "mcp"; name: string; originalName: string | null; raw: string; originalRaw: string }
interface Confirmation { title: string; message: string; label: string; run(): void }
interface McpResult { state: "connected" | "needs-auth" | "failed"; tools: string[]; elapsedMs?: number }
interface PackageTarget { source: string; workspaceId?: string }
const packageKey = ({ source, workspaceId }: PackageTarget) => JSON.stringify([workspaceId ?? "", source]);
const checkBadge = (result?: PackageUpdate) => result && ({ current: "最新", different: "↑ 更新", failed: "失败", unavailable: undefined }[result.state]);
const mcpSeed = JSON.stringify({ command: "", args: [] }, null, 2);
function skillTarget(resource: Resource, workspaceId: string): PackageTarget | undefined {
  return resource.packageSource ? { source: resource.packageSource, workspaceId: resource.scope === "project" ? workspaceId || undefined : undefined } : undefined;
}

export function PiSettingsPage(props: PluginSurfaceProps) { return <Page key={props.host.id} {...props} />; }

function Page({ theme, layout, host }: PluginSurfaceProps) {
  const rpcRead = useRpc(readSnapshot);
  const rpcWorkspaces = useRpc(listWorkspaces);
  const rpcPrepare = useRpc(prepareChanges);
  const rpcPackage = useRpc(preparePackage);
  const rpcResource = useRpc(readResource);
  const rpcPrepareResource = useRpc(prepareResource);
  const rpcCommit = useRpc(commitChanges);
  const rpcDiscard = useRpc(discardChanges);
  const rpcCatalog = useRpc(inventoryModels);
  const rpcRuntimeCatalog = useRpc(runtimeCatalog);
  const rpcSaveApiKey = useRpc(saveApiKey);
  const rpcRemoveApiKey = useRpc(removeApiKey);
  const rpcDiscoverModels = useRpc(discoverProviderModels);
  const rpcTest = useRpc(testModel);
  const rpcProbe = useRpc(probeMcp);
  const rpcSearch = useRpc(searchPackages);
  const rpcSearchSkills = useRpc(searchSkills);
  const rpcVersion = useRpc(packageVersion);
  const rpcStart = useRpc(startSubscription);
  const rpcAuth = useRpc(subscriptionAction);

  const [workspaceId, setWorkspaceId] = useState("");
  const scope: Scope = workspaceId ? { workspaceId } : {};
  const project = Boolean(workspaceId);
  const [workspaces, setWorkspaces] = useState<{ id: string; name: string; directory: string }[]>([]);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<DocumentKind, string>>>({});
  const [tab, setTab] = useState<Tab>("models");
  const [selection, setSelection] = useState("defaults");
  const [inDetail, setInDetail] = useState(false);
  const [search, setSearch] = useState("");
  const [resourceFilter, setResourceFilter] = useState<"all" | "enabled" | "disabled">("all");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [entity, setEntity] = useState<EntityDraft | null>(null);
  const [mcpAddManual, setMcpAddManual] = useState<McpAddManualDraft>({ name: "", raw: mcpSeed });
  const [editor, setEditor] = useState<TextEditor | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [resourcePreview, setResourcePreview] = useState<{ id: string; text: string } | null>(null);
  const [loadingResourceId, setLoadingResourceId] = useState<string | null>(null);
  const [inventory, setInventory] = useState<CatalogModel[] | null>(null);
  const [runtime, setRuntime] = useState<RuntimeCatalog | null>(null);
  const [runtimeLoading, setRuntimeLoading] = useState(false);
  const [providerPickerOpen, setProviderPickerOpen] = useState(false);
  const [pluginAddMethod, setPluginAddMethod] = useState<"package" | "local">("package");
  const [authBusy, setAuthBusy] = useState(false);
  const [mcpResults, setMcpResults] = useState<Record<string, McpResult>>({});
  const [versions, setVersions] = useState<Record<string, PackageUpdate>>({});
  const [scopeOpen, setScopeOpen] = useState(false);
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);

  const mounted = useRef(true);
  const generation = useRef(0);
  const runtimeGen = useRef(0);
  const pending = useRef<string | null>(null);
  const running = useRef(false);
  const draftRevisions = useRef<Partial<Record<DocumentKind, string>>>({});
  const c = theme.colors;

  const doc = (kind: DocumentKind) => snapshot?.documents.find((entry) => entry.kind === kind);
  const text = (kind: DocumentKind) => drafts[kind] ?? doc(kind)?.text ?? "{}\n";
  const edits = (Object.keys(drafts) as DocumentKind[]).filter((kind) => drafts[kind] !== doc(kind)?.text);
  const entityDirty = !!entity && (entity.originalName === null || entity.raw !== entity.originalRaw);
  const dirty = edits.length > 0 || entityDirty;
  const blocked = busy || loading || preview !== null || authBusy;
  const writable = (kind: DocumentKind) => !!doc(kind) && !doc(kind)?.error && !(project && kind === "models");
  const settings = objectOrEmpty(text("settings"));
  const global = objectOrEmpty(snapshot?.globalSettings ?? "{}");
  const modelsDocument = objectOrEmpty(text("models"));
  const modelPatterns = useMemo(
    () => stringList(settings.enabledModels ?? (project ? global.enabledModels : undefined)),
    [settings.enabledModels, global.enabledModels, project],
  );

  function rememberRevision(kind: DocumentKind) {
    draftRevisions.current[kind] ??= doc(kind)?.revision;
  }
  const saveDraft = (kind: DocumentKind, value: string) => {
    rememberRevision(kind);
    setDrafts((old) => ({ ...old, [kind]: value }));
    setError(null); setNotice(null);
  };
  function changeDocument(kind: DocumentKind, update: (current: string) => string) {
    try { saveDraft(kind, update(text(kind))); } catch (e) { setError(errorMessage(e)); }
  }
  const changeProperty = (kind: DocumentKind, path: (string | number)[], value: unknown) => changeDocument(kind, (current) => setProperty(current, path, value));
  const begin = () => { running.current = true; setBusy(true); setError(null); setNotice(null); };
  const finish = () => { running.current = false; if (mounted.current) setBusy(false); };

  async function fetchRuntimeCatalog(patterns: string[], refresh?: string) {
    const id = ++runtimeGen.current;
    setRuntimeLoading(true);
    try {
      const result = await rpcRuntimeCatalog({ patterns, refresh });
      if (mounted.current && id === runtimeGen.current) {
        setRuntime(result);
        if (refresh && result.refreshFailed) setError("远端目录刷新失败，当前显示本地缓存目录。");
        else if (refresh) setNotice("供应商模型目录已刷新。");
      }
    } catch {
      // Non-fatal: models.json custom providers still work without runtime catalog.
    } finally {
      if (mounted.current && id === runtimeGen.current) setRuntimeLoading(false);
    }
  }

  async function load(selectedScope: Scope = scope, savedPaths?: readonly string[]) {
    const current = ++generation.current;
    setLoading(true); setError(null);
    try {
      const state = await rpcRead(selectedScope);
      if (mounted.current && current === generation.current) {
        setSnapshot(state);
        const sameAgent = state.agentDir === snapshot?.agentDir;
        if (!savedPaths || !sameAgent) { draftRevisions.current = {}; setDrafts({}); }
        else {
          const savedKinds = snapshot?.documents.filter((item) => savedPaths.includes(item.path)).map((item) => item.kind) ?? [];
          for (const kind of savedKinds) delete draftRevisions.current[kind];
          setDrafts((previous) => Object.fromEntries(Object.entries(previous).filter(([kind]) => !savedKinds.includes(kind as DocumentKind))));
        }
        const shouldReloadRuntime = !savedPaths || !sameAgent || savedPaths.some((path) => path === doc("models")?.path || path === doc("settings")?.path || path === doc("preferences")?.path);
        if (shouldReloadRuntime) {
          setInventory(null);
          const nextSettings = objectOrEmpty(state.documents.find((d) => d.kind === "settings")?.text ?? "{}");
          const nextGlobal = objectOrEmpty(state.globalSettings);
          const nextPatterns = stringList(nextSettings.enabledModels ?? (selectedScope.workspaceId ? nextGlobal.enabledModels : undefined));
          void fetchRuntimeCatalog(nextPatterns);
        }
        if (!savedPaths || !sameAgent || savedPaths.some((path) => path === doc("mcp")?.path || path === doc("preferences")?.path)) setMcpResults({});
        if (!savedPaths || !sameAgent || state.documents.some((entry) => entry.kind === "settings" && savedPaths.includes(entry.path))) setVersions({});
        setResourcePreview(null);
      }
    } catch (e) {
      if (mounted.current && current === generation.current) { setSnapshot(null); setError(errorMessage(e)); }
    } finally {
      if (mounted.current && current === generation.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current += 1; runtimeGen.current += 1; if (pending.current) void rpcDiscard({ token: pending.current }).catch(() => {}); };
  }, [rpcDiscard]);

  useEffect(() => { void load(workspaceId ? { workspaceId } : {}); }, [workspaceId, rpcRead]);

  useEffect(() => {
    let active = true;
    void rpcWorkspaces({}).then((entries) => { if (active) setWorkspaces(entries); }).catch((e: unknown) => { if (active) setError(`无法列出工作区：${errorMessage(e)}`); });
    return () => { active = false; };
  }, [rpcWorkspaces]);

  // Derived collections
  const mcpRaw = objectOrEmpty(text("mcp"));
  const localServers = isObject(mcpRaw.mcpServers) ? mcpRaw.mcpServers : {};
  const servers = effectiveMcp(project ? objectOrEmpty(snapshot?.globalMcp ?? "{}") : {}, mcpRaw);
  const allRuntimeProviders = runtime?.allProviders ?? [];
  const connectedOAuth = allRuntimeProviders.filter((p) => p.hasOAuth && p.oauthConnected);
  const configuredApiKeys = allRuntimeProviders.filter((p) => p.hasApiKey && (p.apiKeyConfigured || p.apiKeyUnresolved));
  const managedIds = new Set(allRuntimeProviders.map((p) => p.id));
  const customProviders = providerEntries(modelsDocument).filter(([id, entry]) => !isOverridesOnlyEntry(entry) || !managedIds.has(id));
  const models = modelCatalog(modelsDocument, inventory ?? runtime?.models ?? []);
  const resources = snapshot?.resources ?? [];
  const packages = snapshot?.packages ?? [];
  const standaloneExtensions = resources.filter((r) => r.kind === "extension" && !r.packageSource);

  // Auto-select sensible default item per tab so desktop never shows an empty right pane
  useEffect(() => {
    if (!snapshot) return;
    if (tab === "skills" && !selection) {
      const skills = resources.filter((r) => r.kind === "skill");
      const firstGroup =
        (project ? skills.filter((s) => s.scope === "project" && !s.packageSource) : [])
          .concat(skills.filter((s) => s.scope === "global" && !s.packageSource))
          .concat(skills.filter((s) => !!s.packageSource));
      const first = firstGroup[0];
      if (first) setSelection(`resource:${first.id}`);
    } else if (tab === "plugins" && !selection) {
      if (packages[0]) setSelection(`package:${packages[0].source}`);
      else if (standaloneExtensions[0]) setSelection(`resource:${standaloneExtensions[0].id}`);
      else setSelection("builtins");
    } else if (tab === "mcp" && !selection) {
      const names = Object.keys(servers);
      if (names[0]) {
        const firstName = names[0];
        const firstVal = isObject(localServers[firstName]) && Object.hasOwn(localServers, firstName) ? localServers[firstName] : isObject(servers[firstName]) && (servers[firstName] as JsonObject).enabled === false ? { enabled: false } : {};
        const raw = JSON.stringify(firstVal, null, 2);
        setSelection(entityKey(firstName));
        setEntity({ kind: "mcp", name: firstName, originalName: firstName, raw, originalRaw: raw });
      } else {
        setSelection("codemode");
      }
    }
  }, [tab, snapshot, selection]);

  // Auto-load SKILL.md / extension content when a resource is selected
  const currentResource = selection.startsWith("resource:") ? resources.find((resource) => `resource:${resource.id}` === selection) : undefined;
  useEffect(() => {
    if (!currentResource || resourcePreview?.id === currentResource.id) return;
    let cancelled = false;
    setLoadingResourceId(currentResource.id);
    void rpcResource({ ...scope, id: currentResource.id }).then((content) => {
      if (!cancelled && mounted.current) setResourcePreview({ id: currentResource.id, text: content.text });
    }).catch(() => {}).finally(() => {
      if (!cancelled && mounted.current) setLoadingResourceId((prev) => prev === currentResource.id ? null : prev);
    });
    return () => { cancelled = true; };
  }, [currentResource?.id, workspaceId]);

  async function apply(plan: Preview, confirmed: boolean) {
    begin();
    try {
      const result = await rpcCommit({ token: plan.token, confirmed });
      if (!mounted.current) return;
      pending.current = null; setPreview(null); setEditor(null); setNotice(result.message);
      await load(scope, plan.changes.map((change) => change.path));
    } catch (e) { if (mounted.current) { setError(errorMessage(e)); setPreview(plan); } }
    finally { finish(); }
  }
  async function prepare(operation: () => Promise<Preview>) {
    if (blocked || running.current) return;
    begin();
    try {
      const plan = await operation();
      if (!mounted.current) { await rpcDiscard({ token: plan.token }); return; }
      pending.current = plan.token;
      if (plan.changes.length === 0 && plan.artifacts.length === 0) { await rpcDiscard({ token: plan.token }); pending.current = null; setNotice("没有需要写入的改动。"); }
      else if (plan.confirmationRequired) setPreview(plan);
      else await apply(plan, false);
    } catch (e) { if (mounted.current) setError(errorMessage(e)); }
    finally { finish(); }
  }
  async function cancelPreview() {
    if (!preview || busy || running.current) return;
    running.current = true; setBusy(true);
    try { await rpcDiscard({ token: preview.token }); pending.current = null; setPreview(null); setError(null); }
    catch (e) { if (mounted.current) setError(errorMessage(e)); }
    finally { finish(); }
  }
  function run<T>(operation: () => Promise<T>, result: (value: T) => void) {
    if (blocked || running.current) return;
    begin();
    void (async () => {
      try { const value = await operation(); if (mounted.current) result(value); }
      catch (e) { if (mounted.current) setError(errorMessage(e)); }
      finally { finish(); }
    })();
  }
  function ask(title: string, message: string, label: string, action: () => void) {
    setConfirmation({ title, message, label, run: () => { setConfirmation(null); action(); } });
  }

  function entityToDocument() {
    if (!entity || !entityDirty) return;
    const name = entity.name.trim();
    const existing = objectOrEmpty(text("mcp")).mcpServers;
    if (!name || /^(?:__proto__|constructor|prototype)$/.test(name) || /[\x00-\x1f]/.test(name)) throw new Error("请填写有效的服务器名称。");
    if (entity.originalName === null && isObject(existing) && Object.hasOwn(existing, name)) throw new Error("名称已存在，请使用其他名称。");
    const value = setProperty(text("mcp"), ["mcpServers", name], parseObject(entity.raw));
    validateConfig("mcp", value, project);
    return { kind: "mcp" as const, name, value };
  }
  function stageEntity() {
    if (!entity) return true;
    try { const staged = entityToDocument(); if (staged) saveDraft(staged.kind, staged.value); setEntity(null); return true; }
    catch (e) { setError(errorMessage(e)); return false; }
  }
  function saveAll() {
    try {
      const staged = entityToDocument();
      const values = { ...drafts, ...(staged ? { [staged.kind]: staged.value } : {}) };
      const request = (Object.keys(values) as DocumentKind[]).flatMap((kind) => {
        const document = doc(kind); const value = values[kind];
        if (!document || value === undefined || document.text === value) return [];
        const revision = draftRevisions.current[kind] ?? document.revision;
        if (revision !== document.revision) throw new Error(`草稿所依据的文件已变更：${document.path}。请备份草稿后刷新。`);
        return [{ kind, text: value, revision }];
      });
      if (staged) { rememberRevision(staged.kind); setDrafts(values); setSelection(entityKey(staged.name)); }
      setEntity(null);
      if (request.length) void prepare(() => rpcPrepare({ ...scope, edits: request }));
    } catch (e) { setError(errorMessage(e)); }
  }
  function select(next: string, nextTab = tab) {
    if (next === selection && nextTab === tab) { setInDetail(true); return true; }
    if (!stageEntity()) return false;
    if (tab !== nextTab) { setTab(nextTab); setSearch(""); setResourceFilter("all"); setNotice(null); }
    setSelection(next); setInDetail(true); return true;
  }
  function switchTab(next: Tab) {
    if (tab === next || !stageEntity()) return;
    setTab(next); setSearch(""); setResourceFilter("all"); setInDetail(false); setNotice(null);
    setSelection(next === "models" ? "defaults" : "");
  }
  function editMcpServer(name: string, value: JsonObject) {
    if (entity && entity.originalName === name) { setInDetail(true); return; }
    if (!select(entityKey(name))) return;
    const raw = JSON.stringify(value, null, 2);
    setEntity({ kind: "mcp", name, originalName: name, raw, originalRaw: raw });
  }
  function removeEntity(kind: "models" | "mcp", name: string) {
    ask("删除配置？", `将从草稿中移除 ${name}。认证文件不会受影响。`, "删除条目", () => {
      changeProperty(kind, [kind === "models" ? "providers" : "mcpServers", name], undefined);
      setEntity(null);
      setSelection(kind === "models" ? "defaults" : "codemode");
      setInDetail(false);
    });
  }
  function addCustomProvider() {
    if (project || !writable("models")) return;
    const existing = isObject(modelsDocument.providers) ? modelsDocument.providers : {};
    let candidate = "custom-provider";
    let n = 1;
    while (Object.hasOwn(existing, candidate)) candidate = `custom-provider-${n++}`;
    changeProperty("models", ["providers", candidate], { api: "openai-completions", models: [{ id: "" }] });
    select(entityKey(candidate));
  }
  function renameCustomProvider(oldName: string, newName: string) {
    if (!newName || oldName === newName) return;
    if (/^(?:__proto__|constructor|prototype)$/.test(newName) || /[\x00-\x1f]/.test(newName)) { setError("供应商 ID 包含无效字符。"); return; }
    const existing = isObject(modelsDocument.providers) ? modelsDocument.providers : {};
    if (Object.hasOwn(existing, newName)) { setError(`供应商 ID「${newName}」已存在。`); return; }
    const current = existing[oldName];
    if (!isObject(current)) return;
    changeDocument("models", (raw) => setProperty(setProperty(raw, ["providers", newName], current), ["providers", oldName], undefined));
    setSelection(entityKey(newName));
  }
  function updateCustomProvider(name: string, next: JsonObject) {
    changeProperty("models", ["providers", name], next);
  }
  function addCustomModel(providerName: string) {
    const entry = isObject(modelsDocument.providers) && isObject(modelsDocument.providers[providerName]) ? modelsDocument.providers[providerName] as JsonObject : {};
    const list = Array.isArray(entry.models) ? [...entry.models] : [];
    const nextIndex = list.length;
    list.push({ id: "" });
    updateCustomProvider(providerName, { ...entry, models: list });
    select(customModelKey(providerName, nextIndex));
  }
  function sortCustomModels(providerName: string) {
    const entry = isObject(modelsDocument.providers) && isObject(modelsDocument.providers[providerName]) ? modelsDocument.providers[providerName] as JsonObject : {};
    const list = Array.isArray(entry.models) ? [...entry.models] : [];
    if (list.length < 2) return;
    list.sort((a, b) => {
      const nameA = isObject(a) ? String(a.name || a.id || "") : "";
      const nameB = isObject(b) ? String(b.name || b.id || "") : "";
      return nameA.localeCompare(nameB);
    });
    updateCustomProvider(providerName, { ...entry, models: list });
    setNotice("已按名称排序自定义模型（保存后生效）。");
  }

  function packageAction(action: PackageRequest["action"], source: string) {
    const configuration = doc("settings"); const prefs = doc("preferences"); if (!configuration || !prefs) return;
    if (edits.includes("settings") || edits.includes("preferences")) { setError("请先保存或放弃配置草稿，再操作包。"); return; }
    void prepare(() => rpcPackage({ ...scope, action, source, revision: configuration.revision, preferencesRevision: prefs.revision }));
  }
  function checkPackages(targets: PackageTarget[]) {
    const queue = [...new Map(targets.filter(({ source }) => canCheckPackage(source)).map((item) => [packageKey(item), item])).values()];
    if (!queue.length) return;
    run(async () => {
      const results: Record<string, PackageUpdate> = {};
      let cursor = 0;
      const worker = async () => {
        while (mounted.current && cursor < queue.length) {
          const item = queue[cursor++]!;
          try { results[packageKey(item)] = await rpcVersion(item); }
          catch (e) { results[packageKey(item)] = { state: "failed", installed: null, remote: null, message: errorMessage(e) }; }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
      return results;
    }, (results) => {
      setVersions((old) => ({ ...old, ...results }));
      const values = Object.values(results);
      const count = (state: PackageUpdate["state"]) => values.filter((x) => x.state === state).length;
      setNotice(`检查 ${values.length} 个包：${count("different")} 个可更新，${count("current")} 个已是最新。`);
    });
  }
  function openResource(resource: Resource, edit = false) {
    run(() => rpcResource({ ...scope, id: resource.id }), (content) => {
      if (edit) setEditor({ ...content, original: content.text, title: resource.path, resource });
      else setResourcePreview({ id: resource.id, text: content.text });
    });
  }
  function changeInvocation(resource: Resource, enabled: boolean) {
    void prepare(async () => {
      const content = await rpcResource({ ...scope, id: resource.id });
      return rpcPrepareResource({ ...scope, id: resource.id, text: setModelInvocation(content.text, enabled), revision: content.revision });
    });
  }
  function toggleResources(list: Resource[], enabled: boolean) {
    changeDocument("settings", (current) => list.reduce((acc, resource) => resourceLoading(acc, resource, enabled, project), current));
  }
  function resourceEnabled(resource: Resource) {
    if (!edits.includes("settings")) return resource.enabled;
    const key = resource.kind === "skill" ? "skills" : resource.kind === "extension" ? "extensions" : resource.kind === "prompt" ? "prompts" : "themes";
    let path = resource.path;
    let rules = stringList(settings[key]);
    if (resource.packageSource && resource.packageRoot) {
      const root = resource.packageRoot.replace(/\\/g, "/").replace(/\/$/, "");
      path = path.replace(/\\/g, "/");
      if (!path.startsWith(`${root}/`)) return resource.enabled;
      path = path.slice(root.length + 1);
      const entry = Array.isArray(settings.packages) ? settings.packages.find((entry) => sourceOf(entry) === resource.packageSource || (project && resource.scope === "global" && sourceOf(entry) === resource.packageRoot)) : undefined;
      rules = isObject(entry) ? stringList(entry[key]) : [];
    }
    const rule = rules.findLast((rule) => rule === `+${path}` || rule === `-${path}`);
    return rule ? rule.startsWith("+") : resource.enabled;
  }
  function openSource(kind: DocumentKind) {
    const current = doc(kind); if (!current) return;
    try {
      const staged = entityToDocument();
      if (staged) { saveDraft(staged.kind, staged.value); setSelection(entityKey(staged.name)); }
      setEntity(null);
      const draft = staged?.kind === kind ? staged.value : text(kind);
      setEditor({ title: current.path, text: draft, original: draft, revision: current.revision, kind });
    } catch (e) { setError(errorMessage(e)); }
  }

  const probeInput = (kind: "models" | "mcp") => ({ confirmed: true as const, revision: doc(kind)?.revision ?? "", preferencesRevision: doc("preferences")?.revision ?? "" });
  const canProbe = (kind: "models" | "mcp") => !blocked && !!doc(kind) && !doc(kind)?.error && !doc("preferences")?.error && !edits.includes(kind) && !edits.includes("preferences") && !entityDirty;
  const checkModel = (model: CatalogModel) => ask(
    "发送模型测试请求？",
    `Pi 将向 ${model.provider}/${model.id} 发送一条固定测试消息（Reply with OK only），可能产生少量费用。`,
    "发送测试",
    () => run(
      () => rpcTest({ ...probeInput("models"), provider: model.provider, id: model.id }),
      (value) => setNotice(`模型 ${model.id} 响应正常 · ${value.elapsedMs} ms${value.responseText ? ` · "${value.responseText}"` : ""}`),
    ),
  );
  function overrideModel(model: CatalogModel, key: string, value: unknown) {
    const provider = isObject(modelsDocument.providers) ? modelsDocument.providers[model.provider] : undefined;
    const entry = isObject(provider) && isObject(provider.modelOverrides) ? provider.modelOverrides[model.id] : undefined;
    const overrides = isObject(entry) ? { ...entry } : {};
    if (value === undefined) delete overrides[key]; else overrides[key] = value;
    changeProperty("models", ["providers", model.provider, "modelOverrides", model.id], Object.keys(overrides).length ? overrides : undefined);
  }

  const settingsLocked = blocked || !writable("settings");
  const canManagePackages = !settingsLocked && !edits.includes("settings") && !edits.includes("preferences");
  const currentPackage = selection.startsWith("package:") ? packages.find((pkg) => `package:${pkg.source}` === selection) : undefined;
  const selectedEntityName = selection.startsWith("entity:") ? selection.slice(7) : undefined;
  const runtimeScope = runtime ? subscriptionScope(runtime, modelPatterns) : null;
  const scopeBadgeFor = (providerId: string) => {
    if (!runtime || !runtimeScope) return undefined;
    const all = runtime.models.filter((m) => m.provider === providerId);
    if (!all.length) return undefined;
    const on = all.filter((m) => runtimeScope.active.has(`${m.provider}/${m.id}`)).length;
    return `${on}/${all.length}`;
  };

  let list: React.ReactNode;
  let tools: React.ReactNode;
  let sidebarFooter: React.ReactNode;
  let detail: React.ReactNode;
  let footerSummary: string | null = null;
  let footerExtraAction: React.ReactNode = null;
  let compactTitle = "";
  let compactIcon: React.ReactNode = null;

  if (tab === "models") {
    const visibleOAuth = connectedOAuth.filter((p) => matches(search, p.id, p.name, p.oauthName));
    const visibleApiKey = configuredApiKeys.filter((p) => matches(search, p.id, p.name));
    const visibleCustom = customProviders.filter(([id, entry]) => {
      const displayName = isObject(entry) && typeof entry.name === "string" ? entry.name : "";
      const modelIds = isObject(entry) && Array.isArray(entry.models) ? entry.models.map((m) => isObject(m) ? `${m.id ?? ""} ${m.name ?? ""}` : "").join(" ") : "";
      return matches(search, id, displayName, modelIds);
    });

    tools = (
      <Field theme={theme} search label="搜索供应商或模型" placeholder="搜索供应商或模型" value={search} onChangeText={setSearch} />
    );
    sidebarFooter = (
      <SidebarActionButton
        theme={theme}
        label="添加供应商"
        icon="Plus"
        disabled={blocked}
        onPress={() => setProviderPickerOpen(true)}
      />
    );
    list = (
      <>
        <ListRow theme={theme} label="默认值与模型范围" icon="SlidersHorizontal" active={selection === "defaults"} disabled={blocked} onPress={() => select("defaults")} />
        <ListRow theme={theme} label="全部可用模型" icon="List" badge={String(models.length)} active={selection === "catalog"} disabled={blocked} onPress={() => select("catalog")} />

        {visibleOAuth.length > 0 && (
          <>
            <SidebarGroupHeader theme={theme} label="OAuth 订阅" count={String(visibleOAuth.length)} />
            {visibleOAuth.map((p) => {
              const isSelected = selection === `oauth:${p.id}`;
              return (
                <ListRow
                  key={`oauth:${p.id}`}
                  theme={theme}
                  label={p.oauthName ?? p.name}
                  leading={<ProviderBadgeIcon providerId={p.id} hostId={host.id} theme={theme} size={15} active={isSelected} />}
                  badge={scopeBadgeFor(p.id)}
                  trailing={<StatusDot theme={theme} tone="success" />}
                  active={isSelected}
                  disabled={blocked}
                  onPress={() => select(`oauth:${p.id}`)}
                />
              );
            })}
          </>
        )}

        {visibleApiKey.length > 0 && (
          <>
            <SidebarGroupHeader theme={theme} label="API Key 供应商" count={String(visibleApiKey.length)} />
            {visibleApiKey.map((p) => {
              const isSelected = selection === `apikey:${p.id}`;
              return (
                <ListRow
                  key={`apikey:${p.id}`}
                  theme={theme}
                  label={p.name}
                  leading={<ProviderBadgeIcon providerId={p.id} hostId={host.id} theme={theme} size={15} active={isSelected} />}
                  badge={scopeBadgeFor(p.id)}
                  trailing={<StatusDot theme={theme} tone={p.apiKeyUnresolved ? "danger" : "success"} />}
                  active={isSelected}
                  disabled={blocked}
                  onPress={() => select(`apikey:${p.id}`)}
                />
              );
            })}
          </>
        )}

        <SidebarGroupHeader theme={theme} label="自定义供应商" count={String(visibleCustom.length)} />
        {visibleCustom.map(([pName, entry]) => {
          const obj = isObject(entry) ? entry : {};
          const pModels = Array.isArray(obj.models) ? obj.models : [];
          const displayName = typeof obj.name === "string" && obj.name ? obj.name : pName;
          const isSelected = selection === entityKey(pName);
          return (
            <View key={pName} style={{ gap: 1, marginBottom: 4 }}>
              <ListRow
                theme={theme}
                label={displayName}
                leading={<ProviderBadgeIcon providerId={pName} hostId={host.id} theme={theme} size={15} active={isSelected} />}
                badge={scopeBadgeFor(pName) ?? (pModels.length ? `${pModels.length}` : undefined)}
                active={isSelected}
                disabled={blocked}
                onPress={() => select(entityKey(pName))}
              />
              {pModels.map((m, idx) => {
                const mObj = isObject(m) ? m : {};
                const mId = typeof mObj.id === "string" && mObj.id ? mObj.id : `新模型 #${idx + 1}`;
                const mLabel = typeof mObj.name === "string" && mObj.name ? mObj.name : mId;
                const isDef = (settings.defaultProvider ?? (project ? global.defaultProvider : undefined)) === pName && (settings.defaultModel ?? (project ? global.defaultModel : undefined)) === mId;
                return (
                  <ListRow
                    key={customModelKey(pName, idx)}
                    theme={theme}
                    indented
                    label={mLabel}
                    badge={isDef ? "默认" : mObj.reasoning === true ? "T" : undefined}
                    badgeTone={isDef ? "accent" : "muted"}
                    active={selection === customModelKey(pName, idx)}
                    disabled={blocked}
                    onPress={() => select(customModelKey(pName, idx))}
                  />
                );
              })}
              {!project && writable("models") && (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 24, paddingRight: 6, paddingTop: 2 }}>
                  <Button label="+ 模型" small ghost theme={theme} disabled={blocked} onPress={() => addCustomModel(pName)} />
                  {pModels.length >= 2 && <Button label="A–Z" small ghost theme={theme} disabled={blocked} onPress={() => sortCustomModels(pName)} />}
                </View>
              )}
            </View>
          );
        })}

        {runtimeLoading && <View style={{ padding: 8 }}><Caption theme={theme}>正在读取 Pi 供应商目录…</Caption></View>}
        {runtime && !runtime.sdkAvailable && (
          <View style={{ padding: 8 }}>
            <Caption theme={theme} tone="warning">未能连接 Pi SDK，仅展示自定义供应商。</Caption>
          </View>
        )}
      </>
    );

    const oauthMatch = selection.startsWith("oauth:") ? allRuntimeProviders.find((p) => p.id === selection.slice(6)) : undefined;
    const apiKeyMatch = selection.startsWith("apikey:") ? allRuntimeProviders.find((p) => p.id === selection.slice(7)) : undefined;
    const cmodelMatch = selection.startsWith("cmodel:") ? (() => {
      const rest = selection.slice(7);
      const lastColon = rest.lastIndexOf(":");
      if (lastColon < 0) return undefined;
      const pName = rest.slice(0, lastColon);
      const idx = Number(rest.slice(lastColon + 1));
      const pEntry = isObject(modelsDocument.providers) && isObject(modelsDocument.providers[pName]) ? modelsDocument.providers[pName] as JsonObject : undefined;
      const pModels = pEntry && Array.isArray(pEntry.models) ? pEntry.models : undefined;
      if (!pModels || !Number.isInteger(idx) || idx < 0 || idx >= pModels.length) return undefined;
      return { providerName: pName, providerEntry: pEntry!, index: idx, total: pModels.length, model: isObject(pModels[idx]) ? pModels[idx] as JsonObject : {} };
    })() : undefined;
    const customMatch = selectedEntityName && isObject(modelsDocument.providers) && isObject(modelsDocument.providers[selectedEntityName])
      ? [selectedEntityName, modelsDocument.providers[selectedEntityName] as JsonObject] as const
      : undefined;

    if (selection === "catalog") {
      compactTitle = "全部可用模型";
      detail = (
        <ModelsInventory
          theme={theme}
          hostId={host.id}
          inventory={models}
          probeCatalog={inventory ?? runtime?.models ?? null}
          project={project}
          settings={settings}
          global={global}
          disabled={settingsLocked}
          canProbe={canProbe("models")}
          reload={() => run(() => rpcCatalog(probeInput("models")), (res) => { setInventory(res); setNotice(`已通过 Pi CLI 读取 ${res.length} 个模型。`); })}
          test={checkModel}
          changeSettings={(change) => changeDocument("settings", change)}
        />
      );
    } else if ((oauthMatch || apiKeyMatch) && runtime) {
      const targetProvider = oauthMatch ?? apiKeyMatch!;
      const providerMode = oauthMatch ? "oauth" : "apikey";
      compactTitle = providerMode === "oauth" ? (targetProvider.oauthName ?? targetProvider.name) : targetProvider.name;
      compactIcon = <ProviderBadgeIcon providerId={targetProvider.id} hostId={host.id} theme={theme} size={15} />;
      detail = (
        <RuntimeProviderDetail
          key={`${providerMode}:${targetProvider.id}`}
          theme={theme}
          hostId={host.id}
          mode={providerMode}
          provider={targetProvider}
          catalog={runtime}
          modelsDocument={modelsDocument}
          patterns={modelPatterns}
          defaultProvider={typeof (settings.defaultProvider ?? (project ? global.defaultProvider : undefined)) === "string" ? String(settings.defaultProvider ?? global.defaultProvider) : undefined}
          defaultModel={typeof (settings.defaultModel ?? (project ? global.defaultModel : undefined)) === "string" ? String(settings.defaultModel ?? global.defaultModel) : undefined}
          project={project}
          blocked={blocked}
          canScope={!settingsLocked}
          canOverride={!project && writable("models") && !blocked}
          canTest={canProbe("models")}
          onRefreshProvider={() => { void fetchRuntimeCatalog(modelPatterns, targetProvider.id); }}
          onBeginOAuth={async (action) => (await rpcStart({ ...probeInput("models"), provider: targetProvider.id, action })).token}
          onInteractOAuth={(token, request) => rpcAuth({ token, ...request })}
          onOAuthComplete={() => { void load(scope, []); }}
          setAuthBusy={setAuthBusy}
          onSaveApiKey={async (apiKey, serverUrl) => {
            await rpcSaveApiKey({ provider: targetProvider.id, apiKey, serverUrl });
            await fetchRuntimeCatalog(modelPatterns);
          }}
          onRemoveApiKey={async () => {
            await rpcRemoveApiKey({ provider: targetProvider.id });
            await fetchRuntimeCatalog(modelPatterns);
          }}
          onToggleModel={(ref, enabled) => changeDocument("settings", (current) => setProperty(current, ["enabledModels"], toggleSubscriptionModel(runtime, modelPatterns, ref, enabled)))}
          onToggleAllModels={(enabled) => changeDocument("settings", (current) => setProperty(current, ["enabledModels"], toggleProviderModels(runtime, modelPatterns, targetProvider.id, enabled)))}
          onMakeDefault={(m) => changeDocument("settings", (current) => setProperty(setProperty(current, ["defaultProvider"], m.provider), ["defaultModel"], m.id))}
          onTestModel={checkModel}
          onChangeOverride={overrideModel}
        />
      );
    } else if (cmodelMatch) {
      const { providerName, providerEntry, index, total, model } = cmodelMatch;
      const mId = typeof model.id === "string" ? model.id : "";
      compactTitle = mId || `模型 #${index + 1}`;
      compactIcon = <ProviderBadgeIcon providerId={providerName} hostId={host.id} theme={theme} size={15} />;
      const isDef = (settings.defaultProvider ?? (project ? global.defaultProvider : undefined)) === providerName && (settings.defaultModel ?? (project ? global.defaultModel : undefined)) === mId;
      detail = (
        <CustomModelDetail
          key={selection}
          theme={theme}
          hostId={host.id}
          providerName={providerName}
          model={model}
          index={index}
          total={total}
          project={project}
          disabled={blocked || !writable("models")}
          isDefault={isDef}
          canTest={canProbe("models")}
          onChange={(nextModel) => {
            const list = Array.isArray(providerEntry.models) ? [...providerEntry.models] : [];
            list[index] = nextModel;
            updateCustomProvider(providerName, { ...providerEntry, models: list });
          }}
          onMove={(dir) => {
            const list = Array.isArray(providerEntry.models) ? [...providerEntry.models] : [];
            const nextIdx = index + dir;
            if (nextIdx < 0 || nextIdx >= list.length) return;
            const [item] = list.splice(index, 1);
            list.splice(nextIdx, 0, item);
            updateCustomProvider(providerName, { ...providerEntry, models: list });
            setSelection(customModelKey(providerName, nextIdx));
          }}
          onMakeDefault={() => changeDocument("settings", (current) => setProperty(setProperty(current, ["defaultProvider"], providerName), ["defaultModel"], mId))}
          onTest={() => checkModel({ provider: providerName, id: mId, context: String(model.contextWindow ?? ""), maxOutput: String(model.maxTokens ?? ""), reasoning: model.reasoning === true, images: stringList(model.input).includes("image") })}
          onDelete={() => {
            const list = Array.isArray(providerEntry.models) ? providerEntry.models.filter((_, i) => i !== index) : [];
            updateCustomProvider(providerName, { ...providerEntry, models: list.length ? list : undefined });
            setSelection(entityKey(providerName));
          }}
        />
      );
    } else if (customMatch) {
      const [pName, pEntry] = customMatch;
      compactTitle = (typeof pEntry.name === "string" && pEntry.name) || pName;
      compactIcon = <ProviderBadgeIcon providerId={pName} hostId={host.id} theme={theme} size={15} />;
      detail = (
        <CustomProviderDetail
          key={pName}
          theme={theme}
          hostId={host.id}
          name={pName}
          entry={pEntry}
          raw={JSON.stringify(pEntry, null, 2)}
          project={project}
          disabled={blocked || !writable("models")}
          canRename={!project && writable("models")}
          catalog={runtime}
          patterns={modelPatterns}
          canScope={!settingsLocked}
          onRename={(nextName) => renameCustomProvider(pName, nextName)}
          onChangeEntry={(next) => updateCustomProvider(pName, next)}
          onChangeRaw={(nextRaw) => { try { updateCustomProvider(pName, parseObject(nextRaw)); } catch (e) { setError(errorMessage(e)); } }}
          onAddModel={() => addCustomModel(pName)}
          onAddDiscovered={(discoveredList) => {
            const currentModels = Array.isArray(pEntry.models) ? [...pEntry.models] : [];
            const known = new Set(currentModels.flatMap((m) => isObject(m) && typeof m.id === "string" ? [m.id] : []));
            const added = discoveredList.filter((m) => !known.has(m.id));
            if (added.length) {
              updateCustomProvider(pName, { ...pEntry, models: [...currentModels, ...added] });
              setNotice(`已添加 ${added.length} 个发现的模型到草稿。`);
            }
          }}
          onDelete={() => removeEntity("models", pName)}
          onDiscover={(input) => rpcDiscoverModels(input)}
          onToggleProviderScope={runtime ? (enabled) => changeDocument("settings", (current) => setProperty(current, ["enabledModels"], toggleProviderModels(runtime, modelPatterns, pName, enabled))) : undefined}
          onOpenSource={<Button label="打开 models.json" icon="FileCode2" small theme={theme} disabled={blocked || !doc("models")} onPress={() => openSource("models")} />}
        />
      );
    } else {
      compactTitle = "默认值与模型范围";
      detail = (
        <ModelDefaults
          key={doc("settings")?.revision}
          theme={theme}
          project={project}
          disabled={settingsLocked}
          settings={settings}
          global={global}
          update={(key, value) => changeProperty("settings", [key], value)}
          editSource={
            <View style={row}>
              <Button label="打开 settings.json" icon="FileCode2" small theme={theme} disabled={blocked || !doc("settings")} onPress={() => openSource("settings")} />
              {!project && <Button label="打开 models.json" icon="FileCode2" small theme={theme} disabled={blocked || !doc("models")} onPress={() => openSource("models")} />}
            </View>
          }
        />
      );
    }
    footerSummary = runtime?.sdkVersion ? `Pi SDK v${runtime.sdkVersion} · ${models.length} 个模型` : `${models.length} 个模型`;
  } else if (tab === "skills") {
    const allSkills = matchingResources(resources, "skill", search).filter(
      (r) => resourceFilter === "all" || (resourceFilter === "enabled") === resourceEnabled(r),
    );
    const ordered = (items: Resource[]) => [
      ...items.filter((item) => resourceEnabled(item)),
      ...items.filter((item) => !resourceEnabled(item)),
    ];
    const skillGroups = [
      { key: "project", label: "项目技能", items: ordered(allSkills.filter((s) => s.scope === "project" && !s.packageSource)) },
      { key: "global", label: "全局技能", items: ordered(allSkills.filter((s) => s.scope === "global" && !s.packageSource)) },
      { key: "package", label: "包内技能", items: ordered(allSkills.filter((s) => Boolean(s.packageSource))) },
    ].filter((g) => g.items.length > 0);

    const targets = allSkills.flatMap((resource) => {
      const target = skillTarget(resource, workspaceId); return target ? [target] : [];
    });
    const eligible = new Set(targets.filter(({ source }) => canCheckPackage(source)).map(packageKey)).size;
    const selectedTarget = currentResource ? skillTarget(currentResource, workspaceId) : undefined;
    const checkableSkill = selectedTarget && canCheckPackage(selectedTarget.source) ? selectedTarget : undefined;

    tools = (
      <>
        <Field theme={theme} search label="搜索技能" placeholder="搜索技能名称或路径" value={search} onChangeText={setSearch} />
        <SegmentedControl
          label="筛选技能状态"
          theme={theme}
          compact
          disabled={blocked}
          value={resourceFilter}
          options={[{ value: "all", label: "全部" }, { value: "enabled", label: "启用" }, { value: "disabled", label: "停用" }]}
          onChange={setResourceFilter}
        />
      </>
    );
    sidebarFooter = (
      <SidebarActionButton
        theme={theme}
        label="添加技能"
        icon="Plus"
        active={selection === "add"}
        disabled={blocked}
        onPress={() => select("add")}
      />
    );
    list = (
      <>
        {skillGroups.map((group) => {
          const onCount = group.items.filter((item) => resourceEnabled(item)).length;
          return (
            <Fragment key={group.key}>
              <SidebarGroupHeader
                theme={theme}
                label={group.label}
                count={`${onCount}/${group.items.length}`}
                checked={onCount === group.items.length}
                disabled={settingsLocked}
                onToggle={(next) => toggleResources(group.items.filter((item) => resourceEnabled(item) !== next), next)}
              />
              {group.items.map((resource) => {
                const target = skillTarget(resource, workspaceId);
                const enabled = resourceEnabled(resource);
                const upd = target ? versions[packageKey(target)] : undefined;
                return (
                  <ListRow
                    key={resource.id}
                    theme={theme}
                    label={resource.name}
                    detail={resource.packageSource ?? undefined}
                    dotTone={enabled ? "success" : "muted"}
                    dimmed={!enabled}
                    badge={checkBadge(upd)}
                    badgeTone={upd?.state === "different" ? "warning" : "muted"}
                    active={selection === `resource:${resource.id}`}
                    disabled={blocked}
                    onPress={() => select(`resource:${resource.id}`)}
                  />
                );
              })}
            </Fragment>
          );
        })}
        {skillGroups.length === 0 && <View style={{ padding: 12 }}><Caption theme={theme}>没有匹配的技能。</Caption></View>}
      </>
    );

    if (selection === "add") {
      compactTitle = "添加技能";
      detail = (
        <SkillAddPane
          theme={theme}
          blocked={blocked}
          canAct={canManagePackages}
          currentRefs={stringList(settings.skills)}
          searchSkills={(q) => rpcSearchSkills({ query: q })}
          searchNpm={(q) => rpcSearch({ query: q })}
          installPackage={(source) => packageAction("install", source)}
          isInstalled={(source) => packages.some((pkg) => pkg.source === source)}
          onChangeRefs={(next) => changeProperty("settings", ["skills"], next)}
        />
      );
    } else if (currentResource && currentResource.kind === "skill") {
      compactTitle = currentResource.name;
      detail = (
        <ResourceDetail
          key={currentResource.id}
          theme={theme}
          resource={currentResource}
          enabled={resourceEnabled(currentResource)}
          blocked={blocked}
          canLoad={!settingsLocked}
          canEdit={!blocked}
          change={(value) => toggleResources([currentResource], value)}
          toggleInvocation={(value) => changeInvocation(currentResource, value)}
          open={() => openResource(currentResource, true)}
          previewText={() => openResource(currentResource)}
          preview={resourcePreview?.id === currentResource.id ? resourcePreview : undefined}
          loadingPreview={loadingResourceId === currentResource.id}
          update={checkableSkill ? versions[packageKey(checkableSkill)] : undefined}
          onCheck={checkableSkill ? () => checkPackages([checkableSkill]) : undefined}
          onUpdate={checkableSkill && checkableSkill.workspaceId === scope.workspaceId && canManagePackages ? () => packageAction("update", checkableSkill.source) : undefined}
        />
      );
    } else {
      detail = <EmptyState theme={theme} icon="Layers" title="暂无技能" detail="点击左下角「添加技能」从 skills.sh、Pi 包或本地目录引入技能。" />;
    }

    const totalSkills = resources.filter((r) => r.kind === "skill").length;
    const enabledSkills = resources.filter((r) => r.kind === "skill" && resourceEnabled(r)).length;
    footerSummary = `${enabledSkills}/${totalSkills} 项技能启用`;
    if (eligible > 0) {
      footerExtraAction = <Button label={`检查更新 (${eligible})`} icon="RefreshCw" small theme={theme} disabled={blocked} onPress={() => checkPackages(targets)} />;
    }
  } else if (tab === "plugins") {
    const filteredPackages = packages.filter((pkg) =>
      matches(search, pkg.source, pkg.version ?? undefined, pkg.description ?? undefined)
      && (resourceFilter === "all" || (resourceFilter === "enabled") === pkg.enabled),
    );
    const filteredStandalone = standaloneExtensions.filter((ext) =>
      matches(search, ext.name, ext.path)
      && (resourceFilter === "all" || (resourceFilter === "enabled") === resourceEnabled(ext)),
    );
    const targets = packages.map((pkg) => ({ ...scope, source: pkg.source }));
    const eligible = new Set(targets.filter(({ source }) => canCheckPackage(source)).map(packageKey)).size;

    tools = (
      <>
        <Field theme={theme} search label="搜索插件包或独立扩展" placeholder="搜索插件包或扩展" value={search} onChangeText={setSearch} />
        <SegmentedControl
          label="筛选插件状态"
          theme={theme}
          compact
          disabled={blocked}
          value={resourceFilter}
          options={[{ value: "all", label: "全部" }, { value: "enabled", label: "启用" }, { value: "disabled", label: "停用" }]}
          onChange={setResourceFilter}
        />
      </>
    );
    sidebarFooter = (
      <SidebarActionButton
        theme={theme}
        label="添加插件"
        icon="Plus"
        active={selection === "add"}
        disabled={blocked}
        onPress={() => select("add")}
      />
    );
    list = (
      <>
        <ListRow theme={theme} label="Pi 内置扩展" icon="Boxes" detail="mcp · llama.cpp · codemode · tool-search" active={selection === "builtins"} disabled={blocked} onPress={() => select("builtins")} />

        {filteredStandalone.length > 0 && (
          <>
            <SidebarGroupHeader theme={theme} label="独立扩展" count={String(filteredStandalone.length)} />
            {filteredStandalone.map((ext) => {
              const on = resourceEnabled(ext);
              return (
                <ListRow
                  key={ext.id}
                  theme={theme}
                  label={ext.name}
                  detail={ext.scope === "project" ? "项目本地" : "全局本地"}
                  dotTone={on ? "success" : "muted"}
                  dimmed={!on}
                  active={selection === `resource:${ext.id}`}
                  disabled={blocked}
                  onPress={() => select(`resource:${ext.id}`)}
                />
              );
            })}
          </>
        )}

        <SidebarGroupHeader
          theme={theme}
          label={project ? "项目托管包" : "全局托管包"}
          count={`${filteredPackages.filter((p) => p.enabled).length}/${filteredPackages.length}`}
        />
        {filteredPackages.map((pkg) => {
          const upd = versions[packageKey({ ...scope, source: pkg.source })];
          const dotTone = !pkg.enabled ? "muted" : !pkg.path ? "danger" : pkg.status === "installed" ? "warning" : "success";
          return (
            <ListRow
              key={pkg.source}
              theme={theme}
              label={pkg.source}
              detail={pkg.version ? `v${pkg.version}` : undefined}
              dotTone={dotTone}
              dimmed={!pkg.enabled}
              badge={checkBadge(upd) ?? (pkg.filtered ? "筛选" : undefined)}
              badgeTone={upd?.state === "different" ? "warning" : "muted"}
              active={selection === `package:${pkg.source}`}
              disabled={blocked}
              onPress={() => select(`package:${pkg.source}`)}
            />
          );
        })}
        {filteredPackages.length === 0 && filteredStandalone.length === 0 && (
          <View style={{ padding: 12 }}><Caption theme={theme}>{project ? "当前项目未配置插件包。" : "没有匹配的插件包。"}</Caption></View>
        )}
      </>
    );

    if (selection === "add") {
      compactTitle = "添加插件";
      detail = (
        <View style={{ gap: 14 }}>
          <Heading title="添加插件" theme={theme} detail="安装托管 Pi 包（可含扩展、技能、提示词与主题），或直接引用本地扩展路径。" />
          <SegmentedControl
            label="添加插件方式"
            theme={theme}
            disabled={blocked}
            value={pluginAddMethod}
            options={[{ value: "package", label: "安装 npm / Git 包" }, { value: "local", label: "引用本地扩展路径" }]}
            onChange={setPluginAddMethod}
          />
          {pluginAddMethod === "local" ? (
            <ReferencePath theme={theme} kind="extensions" current={stringList(settings.extensions)} blocked={settingsLocked} onChange={(value) => changeProperty("settings", ["extensions"], value)} />
          ) : (
            <PackageInstall theme={theme} blocked={blocked} canAct={canManagePackages} search={(query) => rpcSearch({ query })} install={(source) => packageAction("install", source)} isInstalled={(source) => packages.some((pkg) => pkg.source === source)} />
          )}
        </View>
      );
    } else if (selection === "builtins") {
      compactTitle = "Pi 内置扩展";
      detail = (
        <View style={{ gap: 14 }}>
          <Heading title="Pi 内置扩展" detail="控制 Pi 自带核心扩展的启停；项目级显式规则覆盖全局。" theme={theme} />
          <SectionCard theme={theme}>
            {([
              ["mcp", "MCP 客户端支持，连接 mcp.json 中配置的服务器"],
              ["llama.cpp", "本地 llama.cpp 路由自动发现与接入"],
              ["codemode", "将多个 MCP 工具收口到脚本执行沙箱以节省上下文"],
              ["tool-search", "工具过多时按需检索工具声明"],
            ] as const).map(([builtinName, hint]) => {
              const rules = stringList(settings.extensions);
              const inherited = project ? stringList(global.extensions) : [];
              const rule = [...inherited, ...rules].filter((value) => value === `+builtin:${builtinName}` || value === `-builtin:${builtinName}`).at(-1);
              return (
                <SettingsSwitch
                  key={builtinName}
                  label={builtinName}
                  hint={hint}
                  value={rule !== `-builtin:${builtinName}`}
                  disabled={settingsLocked}
                  onValueChange={(enabled) => changeProperty("settings", ["extensions"], [...rules.filter((value) => value !== `+builtin:${builtinName}` && value !== `-builtin:${builtinName}`), `${enabled ? "+" : "-"}builtin:${builtinName}`])}
                />
              );
            })}
          </SectionCard>
        </View>
      );
    } else if (currentResource) {
      compactTitle = currentResource.name;
      detail = (
        <ResourceDetail
          key={currentResource.id}
          theme={theme}
          resource={currentResource}
          enabled={resourceEnabled(currentResource)}
          blocked={blocked}
          canLoad={!settingsLocked}
          canEdit={!blocked}
          change={(value) => toggleResources([currentResource], value)}
          toggleInvocation={(value) => changeInvocation(currentResource, value)}
          open={() => openResource(currentResource, true)}
          previewText={() => openResource(currentResource)}
          preview={resourcePreview?.id === currentResource.id ? resourcePreview : undefined}
          loadingPreview={loadingResourceId === currentResource.id}
        />
      );
    } else if (currentPackage) {
      compactTitle = currentPackage.source;
      detail = (
        <PackageDetail
          key={currentPackage.source}
          pkg={currentPackage}
          theme={theme}
          settings={settings}
          project={project}
          resources={resources.filter((resource) => resource.packageSource === currentPackage.source && resource.scope === (project ? "project" : "global"))}
          blocked={settingsLocked}
          canAct={canManagePackages}
          update={versions[packageKey({ ...scope, source: currentPackage.source })]}
          onCheck={() => checkPackages([{ ...scope, source: currentPackage.source }])}
          onAction={(action) => packageAction(action, currentPackage.source)}
          openResource={(resource) => select(`resource:${resource.id}`, resource.kind === "skill" ? "skills" : "plugins")}
          setFilters={(key, rules) => {
            const current = Array.isArray(settings.packages) ? settings.packages : [];
            const index = current.findIndex((entry) => sourceOf(entry) === currentPackage.source);
            if (index < 0) return;
            const entry = current[index];
            changeProperty("settings", ["packages", index], { ...(isObject(entry) ? entry : { source: currentPackage.source }), [key]: rules });
          }}
        />
      );
    } else {
      detail = <EmptyState theme={theme} icon="Plug" title="暂无插件包" detail={project ? "此项目未配置独立插件包；全局包请在全局范围管理。" : "点击左下角「添加插件」安装 Pi 包或引用本地扩展。"} />;
    }

    const totalCounts = packages.reduce(
      (acc, pkg) => ({
        extensions: acc.extensions + (pkg.counts?.extensions ?? 0),
        skills: acc.skills + (pkg.counts?.skills ?? 0),
        prompts: acc.prompts + (pkg.counts?.prompts ?? 0),
        themes: acc.themes + (pkg.counts?.themes ?? 0),
      }),
      { extensions: standaloneExtensions.length, skills: 0, prompts: 0, themes: 0 },
    );
    footerSummary = `${totalCounts.extensions} 扩展 · ${totalCounts.skills} 技能 · ${totalCounts.prompts} 提示词 · ${totalCounts.themes} 主题`;
    if (eligible > 0) {
      footerExtraAction = <Button label={`检查全部更新 (${eligible})`} icon="RefreshCw" small theme={theme} disabled={blocked} onPress={() => checkPackages(targets)} />;
    }
  } else if (tab === "mcp") {
    const visible = Object.entries(servers).filter(([name, value]) =>
      matches(search, name, isObject(value) ? `${value.command ?? ""} ${value.url ?? ""}` : undefined)
      && (resourceFilter === "all" || (resourceFilter === "disabled") === (isObject(value) && value.enabled === false)),
    );
    const entry = selectedEntityName && Object.hasOwn(servers, selectedEntityName) && isObject(servers[selectedEntityName]) ? servers[selectedEntityName] : undefined;
    const mcpWritable = writable("mcp") && !blocked;
    const globalRules = project ? (Array.isArray(global.defaultTools) ? stringList(global.defaultTools) : undefined) : (Array.isArray(settings.defaultTools) ? stringList(settings.defaultTools) : undefined);
    const projectRules = project && Array.isArray(settings.defaultTools) ? stringList(settings.defaultTools) : undefined;
    const cmAlways = resolveCodemode(globalRules, projectRules);
    const extRules = [...(project ? stringList(global.extensions) : []), ...stringList(settings.extensions)];
    const cmBuiltinOff = extRules.findLast((r) => r === "+builtin:codemode" || r === "-builtin:codemode") === "-builtin:codemode";
    const cmBadge = cmBuiltinOff ? "已停用" : cmAlways ? "启动启用" : "按需";

    tools = (
      <>
        <Field theme={theme} search label="搜索 MCP 服务器" placeholder="搜索服务器名称或命令" value={search} onChangeText={setSearch} />
        <SegmentedControl
          label="筛选服务器状态"
          theme={theme}
          compact
          disabled={blocked}
          value={resourceFilter}
          options={[{ value: "all", label: "全部" }, { value: "enabled", label: "启用" }, { value: "disabled", label: "停用" }]}
          onChange={setResourceFilter}
        />
      </>
    );
    sidebarFooter = (
      <SidebarActionButton
        theme={theme}
        label="添加 MCP 服务器"
        icon="Plus"
        active={selection === "add"}
        disabled={!mcpWritable}
        onPress={() => {
          setMcpAddManual({ name: "", raw: mcpSeed });
          select("add");
        }}
      />
    );
    const enabledVisible = visible.filter(([, val]) => !(isObject(val) && val.enabled === false)).length;
    list = (
      <>
        <ListRow
          theme={theme}
          label="代码模式（Code Mode）"
          icon="Code2"
          badge={cmBadge}
          badgeTone={cmBuiltinOff ? "warning" : cmAlways ? "accent" : "muted"}
          active={selection === "codemode"}
          disabled={blocked}
          onPress={() => select("codemode")}
        />
        <SidebarGroupHeader
          theme={theme}
          label={project ? "有效 MCP 服务器" : "全局 MCP 服务器"}
          count={`${enabledVisible}/${visible.length}`}
          checked={visible.length > 0 && enabledVisible === visible.length}
          disabled={!mcpWritable || visible.length === 0}
          onToggle={(next) => {
            changeDocument("mcp", (raw) => {
              let out = raw;
              for (const [serverName] of visible) {
                const existingLocal = isObject(localServers[serverName]) ? localServers[serverName] as JsonObject : {};
                out = setProperty(out, ["mcpServers", serverName], { ...existingLocal, enabled: next });
              }
              return out;
            });
          }}
        />
        {visible.map(([sName, value]) => {
          const obj = isObject(value) ? value : {};
          const disabledServer = obj.enabled === false;
          const state = edits.includes("mcp") ? undefined : Object.hasOwn(mcpResults, sName) ? mcpResults[sName]?.state : undefined;
          const dotTone = disabledServer ? "muted" : state === "connected" ? "success" : state === "needs-auth" ? "warning" : state === "failed" ? "danger" : "accent";
          return (
            <ListRow
              key={sName}
              theme={theme}
              label={sName}
              detail={`${project && !Object.hasOwn(localServers, sName) ? "继承 · " : ""}${obj.url ? "HTTP" : obj.command ? "stdio" : "覆盖"}`}
              dotTone={dotTone}
              dimmed={disabledServer}
              badge={disabledServer ? "停用" : state === "connected" ? `${mcpResults[sName]?.tools.length ?? 0} 工具` : state === "needs-auth" ? "需认证" : state === "failed" ? "失败" : undefined}
              badgeTone={state === "connected" ? "success" : state === "needs-auth" ? "warning" : state === "failed" ? "danger" : "muted"}
              active={selection === entityKey(sName)}
              disabled={blocked}
              onPress={() => editMcpServer(sName, isObject(localServers[sName]) && Object.hasOwn(localServers, sName) ? localServers[sName] as JsonObject : disabledServer ? { enabled: false } : {})}
            />
          );
        })}
        {!visible.length && <View style={{ padding: 12 }}><Caption theme={theme}>暂无 MCP 服务器。</Caption></View>}
      </>
    );

    if (selection === "codemode") {
      compactTitle = "代码模式";
      detail = (
        <McpCodeMode
          theme={theme}
          project={project}
          settings={settings}
          global={global}
          mcp={mcpRaw}
          globalMcp={objectOrEmpty(snapshot?.globalMcp ?? "{}")}
          settingsLocked={settingsLocked}
          mcpLocked={!mcpWritable}
          changeSettings={(path, value) => changeProperty("settings", path, value)}
          changeMcp={(path, value) => changeProperty("mcp", path, value)}
        />
      );
    } else if (selection === "add") {
      compactTitle = "添加 MCP 服务器";
      detail = (
        <McpAddPane
          theme={theme}
          project={project}
          disabled={!mcpWritable}
          currentMcpText={text("mcp")}
          takenNames={Object.keys(localServers)}
          manualDraft={mcpAddManual}
          onManualChange={(next) => {
            setMcpAddManual(next);
            setEntity({ kind: "mcp", name: next.name, originalName: null, raw: next.raw, originalRaw: mcpSeed });
          }}
          onAddParsed={(nextMcpText, addedNames) => {
            saveDraft("mcp", nextMcpText);
            setEntity(null);
            const first = addedNames[0];
            if (first) {
              const parsedNext = objectOrEmpty(nextMcpText);
              const firstObj = isObject(parsedNext.mcpServers) && isObject(parsedNext.mcpServers[first]) ? parsedNext.mcpServers[first] as JsonObject : {};
              editMcpServer(first, firstObj);
            }
            setNotice(`已将 ${addedNames.join("、")} 加入草稿，点击右下角「保存」生效。`);
          }}
        />
      );
    } else if (entry && selectedEntityName) {
      compactTitle = selectedEntityName;
      const isLocal = Object.hasOwn(localServers, selectedEntityName);
      const raw = JSON.stringify(isLocal ? localServers[selectedEntityName] : entry.enabled === false ? { enabled: false } : {}, null, 2);
      const item = entity?.originalName === selectedEntityName ? entity : { kind: "mcp" as const, name: selectedEntityName, originalName: selectedEntityName, raw, originalRaw: raw };
      const probe = Object.hasOwn(mcpResults, selectedEntityName) ? mcpResults[selectedEntityName] : undefined;
      const resultStale = edits.includes("mcp") || entityDirty;
      detail = (
        <View style={{ gap: 14 }}>
          <Heading
            title={selectedEntityName}
            theme={theme}
            detail={project && !isLocal ? "继承自全局 mcp.json；编辑状态或暴露规则将创建项目覆盖条目。" : undefined}
            action={
              <View style={row}>
                <ScopeTag scope={project && isLocal ? "project" : "global"} theme={theme} />
                {!project && (
                  <Button
                    label="测试连接"
                    icon="Play"
                    small
                    theme={theme}
                    disabled={!canProbe("mcp") || entry.enabled === false}
                    onPress={() => ask(
                      "测试 MCP 连接？",
                      "Pi 将运行该服务器的 stdio 命令或连接 HTTP 地址并列出工具。仅使用已保存的全局配置，不复用 OAuth 凭据。",
                      "开始测试",
                      () => run(
                        () => rpcProbe({ ...probeInput("mcp"), name: selectedEntityName }),
                        (value) => setMcpResults((old) => ({ ...old, [selectedEntityName]: value })),
                      ),
                    )}
                  />
                )}
                {isLocal && <Button label="删除" icon="Trash2" small danger theme={theme} disabled={!mcpWritable} onPress={() => removeEntity("mcp", selectedEntityName)} />}
              </View>
            }
          />
          {probe && (
            <SectionCard
              theme={theme}
              title={probe.state === "connected" ? `连接成功 · ${probe.tools.length} 个工具` : probe.state === "needs-auth" ? "需要 OAuth 认证" : "连接失败"}
              subtitle={[resultStale ? "（保存前的测试结果）" : "", probe.elapsedMs ? `耗时 ${probe.elapsedMs} ms` : ""].filter(Boolean).join(" ")}
            >
              {probe.state === "needs-auth" && <Caption theme={theme} tone="warning">此探测不复用 mcp-auth.json；请在宿主 Pi CLI 完成 OAuth 登录后验证。</Caption>}
              {probe.state === "failed" && <Caption theme={theme} tone="danger">请检查服务命令、URL、网络与凭据配置。</Caption>}
              {probe.state === "connected" && probe.tools.length > 0 && (
                <View style={row}>
                  {probe.tools.slice(0, 40).map((toolName) => <Badge key={toolName} theme={theme}>{toolName}</Badge>)}
                  {probe.tools.length > 40 && <Caption theme={theme}>+{probe.tools.length - 40} 更多</Caption>}
                </View>
              )}
            </SectionCard>
          )}
          <EntityForm
            key={selection}
            {...item}
            existing
            value={objectOrNull(item.raw)}
            project={project}
            theme={theme}
            disabled={!mcpWritable}
            tools={probe?.tools}
            onName={(n) => setEntity({ ...item, name: n })}
            onRaw={(r) => setEntity({ ...item, raw: r })}
            onValue={(next) => setEntity({ ...item, raw: JSON.stringify(next, null, 2) })}
          />
        </View>
      );
    } else {
      detail = <EmptyState theme={theme} icon="Server" title="暂无 MCP 服务器" detail="点击左下角「添加 MCP 服务器」，支持粘贴 URL、命令或 Claude/Cursor/VS Code/Pi JSON 一键导入。" />;
    }
    footerSummary = `${enabledVisible}/${visible.length} 个 MCP 服务器启用`;
  }

  const relevant = tab === "models" ? ["models", "settings"] as const : tab === "mcp" ? ["mcp", "settings"] as const : ["settings"] as const;
  const invalid = relevant.filter((kind) => doc(kind)?.error);
  const selectedWorkspace = workspaces.find((w) => w.id === workspaceId);

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: c.surface0 }}>
      {/* Single sleek top bar: Tabs on left, Scope + Refresh + Raw JSON on right */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: layout.compact ? 8 : 16,
          paddingVertical: layout.compact ? 6 : 0,
          minHeight: 46,
          borderBottomWidth: 1,
          borderBottomColor: c.border,
          backgroundColor: c.surface1,
        }}
      >
        <View accessibilityRole="tablist" style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 2 }}>
          {tabs.map((item) => {
            const active = tab === item.value;
            return (
              <Pressable
                key={item.value}
                accessibilityRole="tab"
                accessibilityLabel={item.label}
                accessibilityState={{ selected: active, disabled: blocked }}
                disabled={blocked}
                onPress={() => switchTab(item.value)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  minHeight: layout.compact ? 34 : 44,
                  paddingHorizontal: layout.compact ? 8 : 11,
                  borderBottomWidth: 2,
                  borderBottomColor: active ? c.accent : "transparent",
                  backgroundColor: pressed ? c.surface2 : "transparent",
                })}
              >
                <Icon name={item.icon} size={14} color={active ? c.accent : c.foregroundMuted} />
                <Text style={{ color: active ? c.foreground : c.foregroundMuted, fontSize: 13, fontWeight: active ? "600" : "500" }}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={{ ...row, gap: 6 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="全局 / 项目工作区"
            accessibilityState={{ disabled: blocked || dirty, expanded: scopeOpen }}
            disabled={blocked || dirty}
            onPress={() => setScopeOpen(true)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              minHeight: 30,
              maxWidth: layout.compact ? 170 : 260,
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: project ? c.accent : c.border,
              backgroundColor: pressed ? c.surface2 : c.surface0,
              opacity: blocked || dirty ? 0.55 : 1,
            })}
          >
            <Icon name={project ? "FolderGit2" : "Globe"} size={13} color={project ? c.accent : c.foregroundMuted} />
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12, fontWeight: "500", flexShrink: 1 }}>
              {workspaceId ? (selectedWorkspace?.name ?? workspaceId) : "全局配置"}
            </Text>
            <Icon name="ChevronDown" size={12} color={c.foregroundMuted} />
          </Pressable>
          <Button label="原始配置" icon="FileCode2" iconOnly small theme={theme} disabled={blocked || !snapshot} onPress={() => setSourceMenuOpen(true)} />
          <Button
            label="刷新"
            icon="RefreshCw"
            iconOnly
            small
            theme={theme}
            disabled={blocked}
            onPress={() => {
              if (dirty) ask("放弃未保存的草稿？", "此操作将丢弃当前未保存的草稿，并从磁盘重新读取配置。", "放弃草稿并刷新", () => { setEntity(null); setInDetail(false); void load(); });
              else void load();
            }}
          />
        </View>
      </View>

      {snapshot && snapshot.warnings.length > 0 && (
        <ConfigWarnings key={`${workspaceId}:${snapshot.agentDir}`} warnings={snapshot.warnings} theme={theme} layout={layout} />
      )}

      {tab === "models" && snapshot && (
        <View style={{ paddingHorizontal: layout.compact ? 10 : 16, paddingTop: 6 }}>
          <EnabledModelsBanner
            theme={theme}
            catalog={runtime}
            patterns={modelPatterns}
            project={project}
            disabled={settingsLocked}
            onClear={() => changeProperty("settings", ["enabledModels"], project ? [] : undefined)}
            onPrune={() => { if (runtime) changeProperty("settings", ["enabledModels"], pruneStalePatterns(runtime, modelPatterns)); }}
          />
        </View>
      )}

      {error && (
        <View style={{ paddingHorizontal: layout.compact ? 10 : 16, paddingVertical: 6 }}>
          <Banner theme={theme} tone="danger" action={<Button label="关闭" icon="X" iconOnly small ghost theme={theme} onPress={() => setError(null)} />}>
            {error}
          </Banner>
        </View>
      )}

      {invalid.map((kind) => (
        <View key={kind} style={{ paddingHorizontal: layout.compact ? 10 : 16, paddingVertical: 4 }}>
          <Banner
            theme={theme}
            tone="warning"
            action={<Button label="修复原始配置" small theme={theme} disabled={blocked || doc(kind)?.revision === "unreadable"} onPress={() => openSource(kind)} />}
          >
            {doc(kind)?.error}
          </Banner>
        </View>
      ))}

      {/* Main Content */}
      {!snapshot ? (
        <EmptyState
          theme={theme}
          icon={loading ? "Loader" : "AlertCircle"}
          title={loading ? "正在读取 Pi 配置…" : "无法读取 Pi 配置"}
          detail={loading ? "正在扫描 settings.json、models.json、mcp.json 与资源目录。" : "请检查 Pi agent 目录权限或点击右上角刷新重试。"}
        />
      ) : tab === "general" ? (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={{ flex: 1 }}
          contentContainerStyle={{
            paddingHorizontal: layout.compact ? 12 : 24,
            paddingVertical: layout.compact ? 12 : 18,
            maxWidth: 840,
            width: "100%",
            alignSelf: "center",
          }}
        >
          <GeneralSettingsPane
            theme={theme}
            project={project}
            disabled={settingsLocked}
            settings={settings}
            global={global}
            agentDir={shortenPath(snapshot.agentDir)}
            directory={shortenPath(snapshot.directory)}
            onChangeProperty={(path, value) => changeProperty("settings", path, value)}
            onOpenModels={() => switchTab("models")}
            onOpenSource={(kind) => openSource(kind)}
          />
        </ScrollView>
      ) : (
        <Pane
          theme={theme}
          compact={layout.compact}
          inDetail={inDetail}
          backLabel={compactTitle}
          backIcon={compactIcon}
          onBack={() => { if (!blocked && stageEntity()) setInDetail(false); }}
          tools={tools}
          list={list}
          sidebarFooter={sidebarFooter}
          detail={detail}
          revision={`${tab}:${selection}`}
        />
      )}

      {/* Unified Footer */}
      <View
        style={{
          ...row,
          justifyContent: "space-between",
          paddingHorizontal: layout.compact ? 10 : 16,
          paddingVertical: 8,
          borderTopWidth: 1,
          borderTopColor: c.border,
          backgroundColor: c.surface1,
        }}
      >
        <View style={{ flex: 1, minWidth: 120, flexDirection: "row", alignItems: "center", gap: 8 }}>
          {dirty && <Badge theme={theme} tone="warning">未保存改动</Badge>}
          <Text accessibilityLiveRegion="polite" numberOfLines={1} style={{ fontSize: 12, color: notice ? c.statusSuccess : c.foregroundMuted, flexShrink: 1 }}>
            {busy ? "正在处理…" : notice ?? footerSummary ?? (project ? shortenPath(snapshot?.directory ?? "") : shortenPath(snapshot?.agentDir ?? "全局范围"))}
          </Text>
        </View>
        <View style={row}>
          {footerExtraAction}
          {dirty && (
            <Button
              label="放弃草稿"
              small
              theme={theme}
              disabled={blocked}
              onPress={() => { setDrafts({}); draftRevisions.current = {}; setEntity(null); setError(null); setNotice("已放弃未保存的草稿。"); }}
            />
          )}
          <Button
            label={dirty ? `保存（${edits.length + (entityDirty ? 1 : 0)}）` : "保存"}
            icon="Save"
            small
            primary
            theme={theme}
            disabled={blocked || !dirty}
            onPress={saveAll}
          />
        </View>
      </View>

      {/* Modals */}
      <Modal open={scopeOpen} title="切换配置范围" onOpenChange={setScopeOpen}>
        <Modal.Content>
          <Caption theme={theme}>全局配置写入 {shortenPath(snapshot?.agentDir ?? "~/.pi/agent")}；项目配置仅写入所选工作区的 .pi/ 目录。</Caption>
          <ScrollView nestedScrollEnabled style={{ maxHeight: 340 }} contentContainerStyle={{ gap: 4 }}>
            {[{ id: "", name: "全局配置", directory: snapshot?.agentDir ?? "~/.pi/agent" }, ...workspaces].map((ws) => (
              <ListRow
                key={ws.id || "__global__"}
                theme={theme}
                icon={ws.id ? "FolderGit2" : "Globe"}
                label={ws.name}
                detail={shortenPath(ws.directory)}
                active={ws.id === workspaceId}
                onPress={() => {
                  setScopeOpen(false);
                  if (ws.id === workspaceId) return;
                  setEntity(null); setWorkspaceId(ws.id); setSelection(tab === "models" ? "defaults" : ""); setInDetail(false); setSearch(""); setResourceFilter("all"); setNotice(null);
                }}
              />
            ))}
          </ScrollView>
        </Modal.Content>
      </Modal>

      <Modal open={sourceMenuOpen} title="编辑原始配置文件" onOpenChange={setSourceMenuOpen}>
        <Modal.Content>
          <Caption theme={theme}>直接编辑原始 JSON/JSONC，保存前仍会校验格式并审阅 diff。</Caption>
          {(["settings", "models", "mcp"] as const).map((kind) => {
            const d = doc(kind);
            const disabledDoc = !d || d.revision === "unreadable" || (project && kind === "models");
            return (
              <ListRow
                key={kind}
                theme={theme}
                icon="FileCode2"
                label={`${kind}.json`}
                detail={d ? shortenPath(d.path) : undefined}
                badge={d?.error ? "有错误" : project && kind === "models" ? "仅全局" : undefined}
                badgeTone={d?.error ? "danger" : "muted"}
                disabled={disabledDoc}
                onPress={() => { setSourceMenuOpen(false); openSource(kind); }}
              />
            );
          })}
        </Modal.Content>
      </Modal>

      <AddProviderPicker
        open={providerPickerOpen}
        theme={theme}
        hostId={host.id}
        providers={allRuntimeProviders}
        onClose={() => setProviderPickerOpen(false)}
        onAddCustom={addCustomProvider}
        onSelectOAuth={(id) => select(`oauth:${id}`)}
        onSelectApiKey={(id) => select(`apikey:${id}`)}
      />

      <Modal open={editor !== null && !preview} title={editor?.resource ? "编辑技能源文件" : "编辑原始配置"} onOpenChange={(open) => { if (!open && !busy && editor?.text === editor?.original) setEditor(null); }}>
        <Modal.Content>
          <Caption theme={theme} selectable>{editor?.title}</Caption>
          <Caption theme={theme}>{editor?.resource ? "保存将直接修改技能源文件（影响所有使用它的项目）。" : "原始配置可能包含凭据，请勿在共享屏幕时展示。"}</Caption>
          {editor && <CodeInput text={editor.text} theme={theme} readOnly={busy} minHeight={260} onChangeText={(nextText) => setEditor({ ...editor, text: nextText })} />}
          {error && <Banner theme={theme} tone="danger">{error}</Banner>}
          <View style={{ ...row, justifyContent: "flex-end" }}>
            <Button label="放弃编辑" theme={theme} disabled={busy} onPress={() => setEditor(null)} />
            <Button
              label={editor?.resource ? "保存技能" : "加入草稿"}
              theme={theme}
              disabled={busy || editor?.text === editor?.original}
              primary
              onPress={() => {
                if (!editor) return;
                if (editor.kind) { saveDraft(editor.kind, editor.text); setEditor(null); }
                else if (editor.resource) void prepare(() => rpcPrepareResource({ ...scope, id: editor.resource!.id, text: editor.text, revision: editor.revision }));
              }}
            />
          </View>
        </Modal.Content>
      </Modal>

      <Modal open={confirmation !== null} title={confirmation?.title ?? "确认操作"} onOpenChange={(open) => { if (!open) setConfirmation(null); }}>
        <Modal.Content>
          <Caption theme={theme}>{confirmation?.message}</Caption>
          <View style={{ ...row, justifyContent: "flex-end" }}>
            <Button label="取消" theme={theme} onPress={() => setConfirmation(null)} />
            {confirmation && <Button label={confirmation.label} theme={theme} onPress={confirmation.run} primary />}
          </View>
        </Modal.Content>
      </Modal>

      <DiffModal
        preview={preview}
        theme={theme}
        busy={busy}
        error={error}
        onCancel={() => { void cancelPreview(); }}
        onCommit={() => { if (preview && !running.current) void apply(preview, true); }}
      />
    </View>
  );
}
