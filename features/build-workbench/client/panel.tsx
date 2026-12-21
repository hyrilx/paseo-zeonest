import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { TextInput } from "react-native";
import { useRpc, useSubscription, useWorkspace } from "@getpaseo/plugin/client";
import type { PluginSubscriptionState, PluginTab, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import { formatArguments, parseArguments } from "../shared/arguments";
import * as rpc from "../shared/contracts";
import type { ActionKind, Adapter, AndroidDeviceSnapshot, AndroidSelection, Command, Configuration, DetailTabKind, NavTab, RememberedArtifact, Run, Saved, Target, UiPreferences, WorkbenchScope } from "../shared/contracts";
import {
  Badge,
  Button,
  Caption,
  CommandPreview,
  Heading,
  Notice,
  PaneHead,
  Region,
  StopRunButton,
  Tab,
  Tabs,
  VerticalResizeHandle,
  errorMessage,
  styles,
} from "./panel-ui.tsx";
import { ResizeHandle, RunDock } from "./run-dock.tsx";
import type { DetailTab } from "./run-dock.tsx";
import { defaultTool, limitDock, ProbeCompletions } from "./workbench-state";
import { useDiscovery } from "./use-discovery";
import { commonOptions } from "./common-options";
import { OptionPicker } from "./option-picker.tsx";
import { ToolchainModal, type ToolList } from "./toolchain-modal.tsx";
import { ArtifactsPane, ArtifactCard } from "./artifacts-pane.tsx";
import { AndroidDeck } from "./android-deck.tsx";
import { BuildOptionsSection } from "./build-options-section.tsx";
import { ADAPTER_LABELS, SavedConfigsPane, TargetsPane, projectLabel } from "./targets-pane.tsx";
import {
  ensureWorkbenchSession,
  getWorkbenchSession,
  updateWorkbenchSession,
  type CachedPreviewEntry,
  type CachedToolsEntry,
  type CompactArea,
  type DraftState,
} from "./session-store";
import { mountActiveWorkbenchScope } from "./status-store";

type Plan = { command: Command; fingerprint: string };

function optionInput(text: string) {
  try {
    const argv = parseArguments(text);
    if (!rpc.config.shape.options.safeParse(argv).success) return { error: "最多 64 个选项，每项不超过 4096 字符，且不能包含控制字符。" };
    return { argv };
  } catch (error) { return { error: errorMessage(error) }; }
}

const blank: DraftState = {
  options: "",
  artifacts: "",
  initialPresetName: "",
  named: "",
  tool: undefined as string | undefined,
  optionsTouched: false,
};

const MAX_TOOLS_CACHE = 64;
const MAX_PREVIEW_CACHE = 48;
const TAB_STATE_DEBOUNCE_MS = 320;

function readPersistedPrefs(raw: unknown): UiPreferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const selection = typeof obj.selection === "string" && obj.selection.length > 0 ? obj.selection : undefined;
  const dockHeight = typeof obj.dockHeight === "number" && Number.isFinite(obj.dockHeight) && obj.dockHeight > 0 ? obj.dockHeight : undefined;
  const sidebarWidth = typeof obj.sidebarWidth === "number" && Number.isFinite(obj.sidebarWidth) && obj.sidebarWidth > 0 ? obj.sidebarWidth : undefined;
  const parsedAndroid = rpc.androidSelection.safeParse(obj.android);
  const parsedNav = rpc.navTab.safeParse(obj.nav);
  const parsedDetailTab = rpc.detailTab.safeParse(obj.detailTab);
  const parsedRunId = z.uuid().safeParse(obj.runId);
  return {
    selection,
    dockHeight,
    sidebarWidth,
    android: parsedAndroid.success ? parsedAndroid.data : undefined,
    nav: parsedNav.success ? parsedNav.data : undefined,
    detailTab: parsedDetailTab.success ? parsedDetailTab.data : undefined,
    runId: parsedRunId.success ? parsedRunId.data : undefined,
  };
}

function shortToolPill(candidate?: rpc.Candidate, loading?: boolean, verifying?: boolean): string {
  if (!candidate) return loading ? "读取工具链…" : "选择工具链";
  if (verifying) return "检查工具中…";
  if (candidate.gradleRuntime?.status === "incompatible") return "JDK 不兼容";
  if (candidate.checkError) return "工具检查失败";
  if (candidate.androidSdk) {
    const jdkRaw = /(?:openjdk|java) version "([^"+]+)/iu.exec(candidate.version ?? "")?.[1];
    const jdkMajor = jdkRaw ? /^(?:1\.)?(\d+)/u.exec(jdkRaw)?.[1] : undefined;
    const sdk = candidate.androidSdk.platforms[0]?.replace(/^android-/u, "API ") ?? "SDK";
    return jdkMajor ? `JDK ${jdkMajor} · ${sdk}` : `JDK · ${sdk}`;
  }
  if (candidate.version) {
    return candidate.version.length > 26 ? candidate.version.slice(0, 24) + "…" : candidate.version;
  }
  const [name] = candidate.label.split(" · ");
  return name || "工具链";
}

function RunsSubscription({ scope, onSnapshot, onStateChange }: {
  scope: WorkbenchScope;
  onSnapshot(runs: Run[]): void;
  onStateChange(state: PluginSubscriptionState): void;
}) {
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;
  const state = useSubscription(rpc.watchRuns, scope, (event) => {
    onSnapshotRef.current(event.runs);
  });
  useEffect(() => {
    onStateChange(state);
  }, [state, onStateChange]);
  return null;
}

export const buildPanelParams = z.object({
  runId: z.string().optional(),
});
export type BuildPanelParams = z.infer<typeof buildPanelParams>;

export interface BuildWorkbenchProps {
  scope: WorkbenchScope;
  scopeKey: string;
  params?: BuildPanelParams;
  revision?: number;
  layout: PluginWorkspacePanelProps["layout"];
  theme: PluginWorkspacePanelProps["theme"];
  tab?: PluginTab;
  toolbarPrefix?: ReactNode;
  initialPreferences?: UiPreferences;
  onPersistPreferences?: (prefs: UiPreferences) => void;
}

export function BuildPanel(props: PluginWorkspacePanelProps<BuildPanelParams>) {
  // Paseo 0.22.1 plugin workers do not opt into `projectless_workspaces`, so daemon `workspaces.ref`
  // returns null for managed no-project workspaces; forward the client-known directory only for active
  // projectless workspaces so the server can fall back safely without bypassing archived workspaces.
  const fallbackDirectory =
    useWorkspace(
      props.workspaceId,
      (ws) => ((ws.project === null || ws.projectId === null) && !ws.archivingAt && ws.directory.trim().length > 0 ? ws.directory : undefined),
    ) ?? undefined;
  const scope = useMemo<WorkbenchScope>(
    () => (fallbackDirectory ? { workspaceId: props.workspaceId, directory: fallbackDirectory } : { workspaceId: props.workspaceId }),
    [props.workspaceId, fallbackDirectory],
  );
  const scopeKey = JSON.stringify([props.host.id, "ws", props.workspaceId]);
  return (
    <BuildWorkbench
      key={scopeKey}
      scope={scope}
      scopeKey={scopeKey}
      params={props.params}
      revision={props.revision}
      layout={props.layout}
      theme={props.theme}
      tab={props.tab}
    />
  );
}

export function BuildWorkbench({
  scope,
  scopeKey,
  params,
  revision = 0,
  layout,
  theme: { colors },
  tab,
  toolbarPrefix,
  initialPreferences,
  onPersistPreferences,
}: BuildWorkbenchProps) {
  const toast = useToast();
  const initialSession = useRef(getWorkbenchSession(scopeKey)).current;
  const sessionStore = useRef(ensureWorkbenchSession(scopeKey)).current;
  const initialPersisted = useRef<UiPreferences>(readPersistedPrefs(initialPreferences ?? tab?.state)).current;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const persistPrefsRef = useRef(onPersistPreferences);
  persistPrefsRef.current = onPersistPreferences;
  const lastSavedTabState = useRef(JSON.stringify({
    selection: initialPersisted.selection ?? null,
    android: initialPersisted.android ?? null,
    dockHeight: initialPersisted.dockHeight ?? null,
    sidebarWidth: initialPersisted.sidebarWidth ?? null,
    nav: initialPersisted.nav ?? "targets",
    detailTab: initialPersisted.detailTab ?? "output",
    runId: initialPersisted.runId ?? null,
  }));

  const getTools = useRpc(rpc.tools);
  const verify = useRpc(rpc.verify);
  const selectTool = useRpc(rpc.selectTool);
  const getPreview = useRpc(rpc.preview);
  const save = useRpc(rpc.save);
  const remove = useRpc(rpc.remove);
  const start = useRpc(rpc.start);
  const retry = useRpc(rpc.retry);
  const stop = useRpc(rpc.stop);
  const getAndroidDevices = useRpc(rpc.androidDevices);
  const launchEmulator = useRpc(rpc.androidLaunchEmulator);
  const stopAndroidApp = useRpc(rpc.androidStopApp);
  const getArtifactsList = useRpc(rpc.artifactsList);
  const updateArtifact = useRpc(rpc.artifactUpdate);
  const deleteArtifact = useRpc(rpc.artifactDelete);
  const revealArtifact = useRpc(rpc.artifactReveal);
  const installArtifact = useRpc(rpc.artifactInstall);

  const discovery = useDiscovery(scope, scopeKey);
  const { refresh, replaceSaved } = discovery;

  const [runs, setRuns] = useState<Run[]>(() => initialSession?.runs ?? []);
  const [runsState, setRunsState] = useState<PluginSubscriptionState>({ status: "connecting" });
  const [runsReconnect, setRunsReconnect] = useState(0);
  const completions = useRef(new ProbeCompletions());
  const finishedSuccessIds = useRef(new Set<string>((initialSession?.runs ?? []).filter((r) => r.status === "success").map((r) => r.id)));
  const [runId, setRunId] = useState(() => initialSession?.runId ?? initialPersisted.runId ?? "");
  const [detailTab, setDetailTab] = useState<DetailTab>(() => initialSession?.detailTab ?? initialPersisted.detailTab ?? "output");
  const connection = runsState.status === "error" ? errorMessage(runsState.error) : "";

  const [selection, select] = useState(() => initialSession?.selection ?? initialPersisted.selection ?? "");
  const [onlyNew, showOnlyNew] = useState(() => initialSession?.onlyNew ?? false);
  const [resetFilterToken, setResetFilterToken] = useState(0);
  const [nav, setNav] = useState<NavTab>(() => initialSession?.nav ?? initialPersisted.nav ?? "targets");
  const [compactArea, setCompactArea] = useState<CompactArea>(() => initialSession?.compactArea ?? "config");
  const [draft, setDraft] = useState<DraftState>(() => (initialSession?.draft ? { ...initialSession.draft } : blank));
  const [presetResetKey, setPresetResetKey] = useState(0);
  const [androidSel, setAndroidSel] = useState<AndroidSelection | undefined>(() => initialSession?.androidSel ?? initialPersisted.android);
  const [expandedArtifacts, setExpandedArtifacts] = useState(() => initialSession?.expandedArtifacts ?? false);
  const [picker, setPicker] = useState("");
  const [toolchainOpen, setToolchainOpen] = useState(false);
  const argsInput = useRef<TextInput>(null);

  const [toolRevision, reloadTools] = useState(0);
  const [automaticTool, setAutomaticTool] = useState<{ selection: string; id: string }>();
  const [available, setAvailable] = useState<{ selection: string; key: string; value?: ToolList; error?: string } | undefined>(() => {
    const sel = initialSession?.selection ?? initialPersisted.selection ?? "";
    if (!sel || !initialSession?.discovery) return undefined;
    const key = JSON.stringify([sel, initialSession.discovery.revision, 0]);
    const hit = initialSession.toolsCache.get(key);
    return hit ? { selection: sel, key, value: hit.value, error: hit.error } : undefined;
  });
  const [checkError, setCheckError] = useState("");
  const [verifying, setVerifying] = useState(false);
  const verifyingRef = useRef(false);
  const autoVerifiedKeys = useRef(sessionStore.autoVerifiedKeys);
  const toolsCacheRef = useRef(sessionStore.toolsCache);
  const previewCacheRef = useRef(sessionStore.previewCache);
  const aliveScope = useRef(scopeKey);
  aliveScope.current = scopeKey;

  const [preview, setPreview] = useState<{ selection: string; key: string; plan?: Plan; error?: string; field?: "options" | "artifacts" }>();
  const [confirmation, setConfirmation] = useState<{ key?: string; plan: Plan; id?: string }>();
  const [actionError, setActionError] = useState("");
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);

  const [devices, setDevices] = useState<AndroidDeviceSnapshot | undefined>(() => initialSession?.devices);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [rememberedArtifacts, setRememberedArtifacts] = useState<RememberedArtifact[]>(() => initialSession?.rememberedArtifacts ?? []);

  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const [dockHeight, setDockHeight] = useState<number | undefined>(() => initialSession?.dockHeight ?? initialPersisted.dockHeight);
  const [sidebarWidth, setSidebarWidth] = useState<number | undefined>(() => initialSession?.sidebarWidth ?? initialPersisted.sidebarWidth);

  // Direct DOM refs for zero-rerender 60/120fps splitter dragging on web
  const sidebarPaneRef = useRef<View | null>(null);
  const dockPaneRef = useRef<View | null>(null);
  const dockHistoryPaneRef = useRef<View | null>(null);

  const compact = layout.compact || (width > 0 && width <= 860);
  const tight = width > 0 && width <= 530;
  const minSidebar = 210;
  const maxSidebar = width > 0 ? Math.max(minSidebar, Math.min(480, Math.floor(width * 0.48))) : 420;
  const defaultNavWidth = Math.max(242, Math.min(340, Math.round(width * 0.27)));
  const navWidth = compact
    ? Math.max(114, Math.min(180, Math.round(width * 0.36)))
    : limitDock(sidebarWidth ?? defaultNavWidth, minSidebar, maxSidebar);
  const upperAndDock = Math.max(0, height - 54 - (compact ? 37 : 0));
  const minDock = Math.min(116, Math.floor(upperAndDock * 0.45));
  const maxDock = Math.max(minDock, Math.min(Math.floor(upperAndDock * 0.68), upperAndDock - 150));
  const dock = limitDock(dockHeight ?? (height <= 560 ? 132 : limitDock(Math.round(height * 0.33), 168, 300)), minDock, maxDock);

  const all = useMemo(() => discovery.result?.targets ?? [], [discovery.result]);
  const notices = useMemo(() => discovery.result?.notices ?? [], [discovery.result]);
  const hasAndroid = useMemo(() => all.some((t) => t.adapter === "android"), [all]);
  const selected = useMemo(() => all.find((item) => rpc.targetId(item) === selection), [all, selection]);
  const stackNames = useMemo(() => {
    const stacks = new Set<rpc.Adapter>();
    for (const target of all) stacks.add(target.adapter);
    return [...stacks].map((s) => ADAPTER_LABELS[s]);
  }, [all]);
  const newIds = useMemo(() => new Set(discovery.feedback?.added), [discovery.feedback]);
  const viewingNew = useMemo(() => onlyNew && all.some((target) => newIds.has(rpc.targetId(target))), [onlyNew, all, newIds]);

  // Auto-select best initial target so the workbench opens directly into an actionable deck
  useEffect(() => {
    if (!all.length) return;
    if (selection && all.some((t) => rpc.targetId(t) === selection)) return;
    const preferred = all.find((t) => t.adapter === "android")
      ?? all.find((t) => !t.operation)
      ?? all[0];
    if (preferred) select(rpc.targetId(preferred));
  }, [all, selection]);

  // Synchronize Android selection defaults whenever an Android target is active
  const effectiveAndroidSel = useMemo<AndroidSelection | undefined>(() => {
    if (selected?.adapter !== "android" || !selected.android?.modules.length) return undefined;
    const modules = selected.android.modules;
    const mod = modules.find((m) => m.path === androidSel?.module)
      ?? modules.find((m) => m.path === selected.android?.defaultModule)
      ?? modules[0]!;
    const variant = androidSel?.variant && mod.variants.includes(androidSel.variant)
      ? androidSel.variant
      : mod.defaultVariant;
    const online = (devices?.devices ?? []).filter((d) => d.state === "device");
    const deviceSerial = online.find((d) => d.serial === androidSel?.deviceSerial)?.serial ?? online[0]?.serial;
    return {
      module: mod.path,
      variant,
      format: androidSel?.format ?? "apk",
      deviceSerial,
    };
  }, [selected, androidSel, devices]);

  // Keep module-level session snapshot synchronized for instant zero-reload re-entry across unmount/remount
  useEffect(() => {
    updateWorkbenchSession(scopeKey, {
      selection: selection || undefined,
      androidSel,
      draft,
      nav,
      compactArea,
      runId: runId || undefined,
      detailTab,
      dockHeight,
      sidebarWidth,
      expandedArtifacts,
      onlyNew,
    });
  }, [scopeKey, selection, androidSel, draft, nav, compactArea, runId, detailTab, dockHeight, sidebarWidth, expandedArtifacts, onlyNew]);

  // Mark this scope as actively viewed (respecting background tab visibility via workspaceLayout) so external badges clear only when the user actually views the panel
  const tabId = tab?.id;
  useEffect(() => mountActiveWorkbenchScope(scope, tabId), [scope, tabId]);

  // Persist lightweight UI preferences debounced so rapid resizes/switches never spam the host layout store or disk
  useEffect(() => {
    const validRunId = z.uuid().safeParse(runId).success ? runId : undefined;
    const nextTabPayload = {
      selection: selection || null,
      android: effectiveAndroidSel ?? null,
      dockHeight: dockHeight ?? null,
      sidebarWidth: sidebarWidth ?? null,
      nav,
      detailTab,
      runId: validRunId ?? null,
    };
    const serialized = JSON.stringify(nextTabPayload);
    if (serialized === lastSavedTabState.current) return;
    const timer = setTimeout(() => {
      if (serialized === lastSavedTabState.current) return;
      lastSavedTabState.current = serialized;
      try {
        tabRef.current?.setState(nextTabPayload);
      } catch { /* Host tab persistence is best-effort. */ }
      if (persistPrefsRef.current) {
        const cleanPrefs: UiPreferences = {
          ...(selection ? { selection } : {}),
          ...(effectiveAndroidSel ? { android: effectiveAndroidSel } : {}),
          ...(dockHeight !== undefined ? { dockHeight } : {}),
          ...(sidebarWidth !== undefined ? { sidebarWidth } : {}),
          nav,
          detailTab: detailTab as DetailTabKind,
          ...(validRunId ? { runId: validRunId } : {}),
        };
        try {
          persistPrefsRef.current(cleanPrefs);
        } catch { /* Best-effort screen preference persistence. */ }
      }
    }, TAB_STATE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [selection, effectiveAndroidSel, dockHeight, sidebarWidth, nav, detailTab, runId]);

  const hasLiveRun = useMemo(() => runs.some((r) => rpc.live(r.status)), [runs]);
  const liveRunSummary = useMemo(() => {
    const stopping = runs.find((r) => r.status === "stopping");
    if (stopping) return "工作台：停止中";
    const running = runs.find((r) => r.status === "running");
    if (running) {
      return running.action === "sync" || running.operation === "probe" ? "工作台：同步中" : "工作台：构建中";
    }
    if (runs.some((r) => r.status === "queued")) return "工作台：排队中";
    return null;
  }, [runs]);
  const latestRunStatus = runs[0]?.status;
  const setTabTitle = tab?.setTitle;
  useEffect(() => {
    if (!setTabTitle) return;
    if (liveRunSummary) setTabTitle(liveRunSummary);
    else if (latestRunStatus === "failed") setTabTitle("工作台：构建失败");
    else if (latestRunStatus === "interrupted") setTabTitle("工作台：构建中断");
    else setTabTitle(null);
  }, [setTabTitle, liveRunSummary, latestRunStatus]);

  // Load remembered artifacts
  const refreshArtifacts = useCallback(() => {
    void getArtifactsList(scope).then(
      (list) => {
        setRememberedArtifacts(list);
        updateWorkbenchSession(scopeKey, { rememberedArtifacts: list });
      },
      () => { /* Non-fatal */ },
    );
  }, [getArtifactsList, scope, scopeKey]);

  useEffect(() => { refreshArtifacts(); }, [refreshArtifacts]);

  // Load Android devices when workspace has Android project or APK artifacts
  const refreshDevices = useCallback(() => {
    setDevicesLoading(true);
    void getAndroidDevices(scope).then(
      (snap) => {
        setDevices(snap);
        updateWorkbenchSession(scopeKey, { devices: snap });
      },
      () => { /* Ignore */ },
    ).finally(() => setDevicesLoading(false));
  }, [getAndroidDevices, scope, scopeKey]);

  const hasApkArtifacts = useMemo(() => rememberedArtifacts.some((a) => a.kind === "apk"), [rememberedArtifacts]);
  useEffect(() => {
    if (hasAndroid || hasApkArtifacts) refreshDevices();
  }, [hasAndroid, hasApkArtifacts, refreshDevices]);

  const onlineDevice = useMemo(() => {
    const online = (devices?.devices ?? []).filter((d) => d.state === "device");
    return online.find((d) => d.serial === effectiveAndroidSel?.deviceSerial) ?? online[0];
  }, [devices, effectiveAndroidSel?.deviceSerial]);

  const toolsKey = JSON.stringify([selection, discovery.revision, toolRevision]);
  const exactTools = available?.key === toolsKey && selected ? available : undefined;
  const currentTools = selected && available?.selection === selection ? available : undefined;
  const tools = currentTools?.value;
  const toolsLoading = !!selected && !exactTools;
  const tool = draft.tool ?? (automaticTool?.selection === selection ? automaticTool.id : tools ? defaultTool(tools.candidates, tools.selected) : "");
  const actual = useMemo(() => tools?.candidates.find((item) => item.id === tool), [tools, tool]);
  const suggestedOptions = actual?.probeOptions?.length ? formatArguments(actual.probeOptions) : "";
  const options = draft.optionsTouched ? draft.options : suggestedOptions;
  const parsed = useMemo(() => optionInput(options), [options]);
  const artifacts = useMemo(() => draft.artifacts.split("\n").map((line) => line.trim()).filter(Boolean), [draft.artifacts]);
  const artifactError = useMemo(
    () => (!rpc.config.shape.artifacts.safeParse(artifacts).success ? "最多 8 条产物路径，每条不超过 1024 字符。" : undefined),
    [artifacts],
  );

  const buildConfiguration = useCallback((actionOverride?: ActionKind): Configuration | undefined => {
    if (!selected || !actual || !parsed.argv || artifactError) return undefined;
    const action: ActionKind = actionOverride ?? (selected.operation === "probe" ? "probe" : "build");
    return {
      target: { adapter: selected.adapter, project: selected.project, name: selected.name },
      tool,
      options: parsed.argv,
      artifacts,
      action,
      android: selected.adapter === "android" ? effectiveAndroidSel : undefined,
    };
  }, [selected, actual, parsed.argv, artifactError, tool, artifacts, effectiveAndroidSel]);

  const configuration = useMemo(() => buildConfiguration(), [buildConfiguration]);
  const planKey = useMemo(() => (configuration ? JSON.stringify([toolsKey, configuration]) : undefined), [toolsKey, configuration]);
  const currentPreview = preview?.key === planKey ? preview : undefined;
  const plan = currentPreview?.plan;
  const displayPlan = currentPreview?.plan ?? (preview?.selection === selection ? preview.plan : undefined);
  const pathError = artifactError ?? (currentPreview?.field === "artifacts" ? currentPreview.error : undefined);
  const previewError = currentPreview?.field ? undefined : currentPreview?.error;
  const confirm = confirmation && (confirmation.id ? confirmation.id === runId : confirmation.key === planKey && !!planKey) ? confirmation : undefined;
  const current = useMemo(() => runs.find((row) => row.id === runId), [runs, runId]);

  const activeRunForTarget = useMemo(() => {
    if (!selected) return undefined;
    return runs.find((r) => rpc.live(r.status) && r.configuration.target.adapter === selected.adapter && r.configuration.target.project === selected.project);
  }, [runs, selected]);

  const action = !busy && !connection;
  // Transient loading/busy states disable actions without flashing a layout-shifting warning banner.
  const blocked = busy ? "正在提交操作" : connection ? "无法读取运行状态" : discovery.busy ? "正在刷新目标"
    : !selected ? (selection ? "原目标已失效，请重新选择" : "请先选择目标") : selected.blocked
      || (currentTools?.error ? "无法读取工具链，请重试" : !tools ? "正在查找工具链" : undefined)
      || (!actual ? (tool ? "所选工具已失效，请在工具链中重选" : "请选择可用的工具") : undefined)
      || (actual?.gradleRuntime?.status === "incompatible" ? "所选 JDK 不兼容，请点右上角工具链切换" : undefined)
      || (parsed.error || artifactError || currentPreview?.field ? "请修正配置中的字段错误" : undefined)
      || (previewError ? "命令预览失败" : "");

  const blockingNotice = useMemo(() => {
    if (!selected || actionError || confirm) return undefined;
    if (connection) return { title: "无法读取运行状态", message: connection, toolAction: false };
    if (selected.blocked) return { title: "当前目标不可执行", message: selected.blocked, toolAction: false };
    if (currentTools?.error) return { title: "无法读取工具链", message: currentTools.error, toolAction: true };
    if (exactTools?.value && !actual) {
      return {
        title: "未找到可用工具链",
        message: tool ? "所选工具已失效，请在工具链中重选。" : "当前环境缺少可用工具，请打开工具链查看环境提示。",
        toolAction: true,
      };
    }
    if (actual?.gradleRuntime?.status === "incompatible") {
      return { title: "JDK 版本不兼容", message: actual.gradleRuntime.reason, toolAction: true };
    }
    if (actual?.checkError) {
      return { title: "工具链检查失败", message: actual.checkError, toolAction: true };
    }
    if (previewError) return { title: "当前不可执行", message: previewError, toolAction: false };
    return undefined;
  }, [selected, actionError, confirm, connection, currentTools?.error, exactTools?.value, actual, tool, previewError]);

  // Handle runs snapshot + auto-refresh discovery on probe/sync completion + auto-refresh artifacts on build success
  const handleRunsSnapshot = useCallback((rows: Run[]) => {
    setRuns(rows);
    updateWorkbenchSession(scopeKey, { runs: rows });
    const probes = completions.current.observe(rows);
    if (probes.length) refresh(probes);
    let hasNewSuccess = false;
    for (const r of rows) {
      if (r.status === "success" && !finishedSuccessIds.current.has(r.id)) {
        finishedSuccessIds.current.add(r.id);
        hasNewSuccess = true;
      }
    }
    if (hasNewSuccess) refreshArtifacts();
  }, [scopeKey, refresh, refreshArtifacts]);

  const reconnectRuns = useCallback(() => {
    setRunsState({ status: "connecting" });
    setRunsReconnect((n) => n + 1);
  }, []);

  const mountedScope = useRef(scopeKey);
  useEffect(() => {
    if (mountedScope.current === scopeKey) return;
    mountedScope.current = scopeKey;
    completions.current = new ProbeCompletions();
    finishedSuccessIds.current = new Set();
    autoVerifiedKeys.current = new Set();
    toolsCacheRef.current.clear();
    previewCacheRef.current.clear();
    setRuns([]);
    setRunId("");
    setRunsState({ status: "connecting" });
  }, [scopeKey]);

  const requestedRunId = params?.runId;
  useEffect(() => {
    if (!requestedRunId) return;
    setRunId(requestedRunId);
    setDetailTab("output");
    setConfirmation(undefined);
  }, [requestedRunId, revision]);

  useEffect(() => { if (pathError) setExpandedArtifacts(true); }, [pathError]);

  // Fetch tools for selected target (reuse in-memory cache within same discovery/tool revision)
  useEffect(() => {
    if (!selected) return;
    const cached = toolsCacheRef.current.get(toolsKey);
    if (cached) {
      setAvailable({ selection, key: toolsKey, value: cached.value, error: cached.error });
      if (cached.value) {
        const id = defaultTool(cached.value.candidates, cached.value.selected);
        if (id) setAutomaticTool((old) => (old?.selection === selection ? old : { selection, id }));
      }
      return;
    }
    let cancelled = false;
    getTools({ ...scope, target: selected }).then((value) => {
      if (cancelled) return;
      if (toolsCacheRef.current.size >= MAX_TOOLS_CACHE) {
        const oldest = toolsCacheRef.current.keys().next();
        if (!oldest.done) toolsCacheRef.current.delete(oldest.value);
      }
      toolsCacheRef.current.set(toolsKey, { value });
      setAvailable({ selection, key: toolsKey, value });
      const id = defaultTool(value.candidates, value.selected);
      if (id) setAutomaticTool((old) => (old?.selection === selection ? old : { selection, id }));
    }, (error) => {
      if (cancelled) return;
      setAvailable({ selection, key: toolsKey, error: errorMessage(error) });
    });
    return () => { cancelled = true; };
  }, [selected, selection, getTools, scope, toolsKey]);

  // Seamless auto-verify: verify compatible tool automatically in background so user never hits manual verify wall
  useEffect(() => {
    if (!selected || !actual || actual.version || actual.checkError || actual.gradleRuntime?.status === "incompatible" || verifyingRef.current || hasLiveRun || lock.current) return;
    const autoKey = `${scopeKey}:${selection}:${actual.id}`;
    if (autoVerifiedKeys.current.has(autoKey)) return;
    autoVerifiedKeys.current.add(autoKey);
    const targetScopeKey = scopeKey;
    verifyingRef.current = true;
    setVerifying(true);
    setCheckError("");
    void verify({ ...scope, configuration: { target: selected, tool: actual.id, options: [], artifacts: [] } })
      .then(() => {
        if (aliveScope.current === targetScopeKey) reloadTools((n) => n + 1);
      }, (error) => {
        if (aliveScope.current === targetScopeKey) {
          setCheckError(errorMessage(error));
          reloadTools((n) => n + 1);
        }
      })
      .finally(() => {
        verifyingRef.current = false;
        if (aliveScope.current === targetScopeKey) setVerifying(false);
      });
  }, [selected, actual, scope, scopeKey, selection, hasLiveRun, verify]);

  // Fetch debounced command preview (reuse cache for unchanged planKey)
  useEffect(() => {
    if (!configuration || !planKey || actual?.gradleRuntime?.status === "incompatible") return;
    const cached = previewCacheRef.current.get(planKey);
    if (cached) {
      setPreview({ selection, key: planKey, ...cached });
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void getPreview({ ...scope, configuration }).then((result) => {
        if (cancelled) return;
        const entry: CachedPreviewEntry = result.kind === "invalid"
          ? { error: result.message, field: result.field }
          : { plan: result };
        if (previewCacheRef.current.size >= MAX_PREVIEW_CACHE) {
          const oldest = previewCacheRef.current.keys().next();
          if (!oldest.done) previewCacheRef.current.delete(oldest.value);
        }
        previewCacheRef.current.set(planKey, entry);
        setPreview({ selection, key: planKey, ...entry });
      }, (error) => {
        if (!cancelled) setPreview({ selection, key: planKey, error: errorMessage(error) });
      });
    }, 180);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [configuration, planKey, selection, actual?.gradleRuntime?.status, getPreview, scope]);

  const perform = useCallback((task: () => Promise<void>, onError?: (message: string) => void) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setActionError("");
    const handleErr = onError ?? ((message: string) => { setActionError(message); setCompactArea("config"); });
    void task().catch((error) => handleErr(errorMessage(error))).finally(() => { lock.current = false; setBusy(false); });
  }, []);

  const submitted = useCallback((run: Run) => {
    completions.current.watch(run);
    setRuns((rows) => [run, ...rows.filter((row) => row.id !== run.id)]);
    setConfirmation(undefined);
    setRunId(run.id);
    setDetailTab("output");
  }, []);

  const latestRef = useRef({
    selected,
    selection,
    actual,
    tool,
    buildConfiguration,
    configuration,
    planKey,
    current,
    runId,
    draftNamed: draft.named,
    onlineDevice,
  });
  latestRef.current = {
    selected,
    selection,
    actual,
    tool,
    buildConfiguration,
    configuration,
    planKey,
    current,
    runId,
    draftNamed: draft.named,
    onlineDevice,
  };

  const executeAction = useCallback(async (actionKind?: ActionKind) => {
    const { selected: sel, actual: act, buildConfiguration: buildCfg, planKey: pKey } = latestRef.current;
    if (!sel || !act) return;
    const nextConfig = buildCfg(actionKind);
    if (!nextConfig) return;
    // Ensure tool is verified automatically before starting
    if (!act.version) {
      await verify({ ...scope, configuration: { target: sel, tool: act.id, options: [], artifacts: [] } });
      reloadTools((n) => n + 1);
    }
    const freshPreview = await getPreview({ ...scope, configuration: nextConfig });
    if (freshPreview.kind === "invalid") {
      throw new Error(freshPreview.message);
    }
    const result = await start({ ...scope, configuration: nextConfig, fingerprint: freshPreview.fingerprint });
    if (result.kind === "changed") {
      setConfirmation({ key: pKey, plan: result });
      return;
    }
    submitted(result.run);
  }, [scope, verify, getPreview, start, submitted]);

  const handleRunAction = useCallback((actionKind?: ActionKind) => {
    perform(() => executeAction(actionKind));
  }, [perform, executeAction]);

  const submitConfirmed = useCallback(async (next: Plan, id?: string) => {
    const { configuration: cfg, planKey: pKey } = latestRef.current;
    const result = id
      ? await retry({ ...scope, id, fingerprint: next.fingerprint })
      : cfg && await start({ ...scope, configuration: cfg, fingerprint: next.fingerprint });
    if (!result) return;
    if (result.kind === "changed") { setConfirmation({ key: pKey, plan: result, id }); return; }
    submitted(result.run);
  }, [scope, retry, start, submitted]);

  const changeDraft = useCallback((update: Partial<typeof blank>) => {
    if (lock.current) return;
    setDraft((old) => ({ ...old, ...update }));
    setConfirmation(undefined);
    setActionError("");
  }, []);

  const openTarget = useCallback((target: Target | Saved["target"], saved?: Saved) => {
    if (lock.current) return;
    const targetKey = rpc.targetId(target);
    if (!saved && latestRef.current.selection === targetKey) { setCompactArea("config"); return; }
    if (latestRef.current.selection !== targetKey) setAutomaticTool(undefined);
    setPicker("");
    select(targetKey);
    setCheckError("");
    setActionError("");
    setConfirmation(undefined);
    setDraft(saved ? {
      tool: saved.tool,
      options: formatArguments(saved.options),
      artifacts: saved.artifacts.join("\n"),
      initialPresetName: saved.name,
      named: saved.name,
      optionsTouched: true,
    } : blank);
    setPresetResetKey((n) => n + 1);
    if (saved?.android) setAndroidSel(saved.android);
    setExpandedArtifacts(false);
    if (saved) setResetFilterToken((n) => n + 1);
    if (saved || !("operation" in target) || target.operation !== "probe") showOnlyNew(false);
    setCompactArea("config");
  }, []);

  const handleSelectTarget = useCallback((target: Target) => {
    openTarget(target);
  }, [openTarget]);

  const checkToolManually = useCallback(() => {
    const { selected: sel, actual: act, tool: tId } = latestRef.current;
    if (!sel || !act) return;
    setCheckError("");
    perform(async () => {
      try {
        await verify({ ...scope, configuration: { target: sel, tool: tId, options: [], artifacts: [] } });
        toast.show("工具链检查通过", { variant: "success" });
      } finally {
        reloadTools((n) => n + 1);
      }
    }, setCheckError);
  }, [perform, verify, scope, toast]);

  const retryRun = useCallback(() => {
    const cur = latestRef.current.current;
    if (!cur) return;
    perform(async () => {
      const result = await retry({ ...scope, id: cur.id });
      if (result.kind === "started") submitted(result.run);
      else { setConfirmation({ id: cur.id, plan: result }); setCompactArea("config"); }
    });
  }, [perform, retry, scope, submitted]);

  const handleStopRun = useCallback((id: string) => {
    perform(async () => { await stop({ ...scope, id }); });
  }, [perform, stop, scope]);

  const handleStopSelectedRun = useCallback(() => {
    const id = latestRef.current.runId;
    if (id) handleStopRun(id);
  }, [handleStopRun]);

  const handleSelectRun = useCallback((id: string) => {
    if (!lock.current) {
      setRunId(id);
      setConfirmation(undefined);
    }
  }, []);

  const handleOpenRun = useCallback((id: string) => {
    setRunId(id);
    setDetailTab("output");
  }, []);

  const handleLaunchEmulator = useCallback((avd: string) => {
    perform(async () => {
      const res = await launchEmulator({ ...scope, avd });
      toast.show(res.message, { variant: "info" });
    });
  }, [perform, launchEmulator, scope, toast]);

  const handleStopAndroidApp = useCallback((deviceSerial: string, applicationId: string) => {
    perform(async () => {
      const res = await stopAndroidApp({ ...scope, deviceSerial, applicationId });
      toast.show(res.message, { variant: "success" });
    });
  }, [perform, stopAndroidApp, scope, toast]);

  const handleInstallArtifact = useCallback((item: RememberedArtifact, launchApp: boolean) => {
    const device = latestRef.current.onlineDevice;
    if (!device) {
      toast.error("请先连接 Android 设备或启动模拟器");
      return;
    }
    perform(async () => {
      const res = await installArtifact({ ...scope, id: item.id, deviceSerial: device.serial, launch: launchApp });
      submitted(res.run);
      toast.show(launchApp ? `正在安装并启动 ${item.name}` : `正在安装 ${item.name}`, { variant: "info" });
    });
  }, [perform, installArtifact, scope, submitted, toast]);

  const handleRevealArtifact = useCallback((item: RememberedArtifact) => {
    perform(async () => {
      const res = await revealArtifact({ ...scope, id: item.id });
      if (!res.revealed) toast.show(`产物位置：${res.path}`, { variant: "info" });
    });
  }, [perform, revealArtifact, scope, toast]);

  const handlePinArtifact = useCallback((item: RememberedArtifact) => {
    perform(async () => {
      const next = await updateArtifact({ ...scope, id: item.id, pinned: !item.pinned });
      setRememberedArtifacts(next);
      toast.show(item.pinned ? "已取消固定" : "已固定该产物（不会被自动淘汰）", { variant: "success" });
    });
  }, [perform, updateArtifact, scope, toast]);

  const handleDeleteArtifact = useCallback((item: RememberedArtifact) => {
    perform(async () => {
      const next = await deleteArtifact({ ...scope, id: item.id });
      setRememberedArtifacts(next);
      toast.show("已删除产物记录", { variant: "info" });
    });
  }, [perform, deleteArtifact, scope, toast]);

  const setOptions = useCallback((value: string) => changeDraft({ options: value, optionsTouched: true }), [changeDraft]);
  const setArtifactsDraft = useCallback((value: string) => changeDraft({ artifacts: value }), [changeDraft]);
  const handleToggleArtifacts = useCallback(() => setExpandedArtifacts((open) => !open), []);
  const handleOpenOptionPicker = useCallback(() => setPicker(latestRef.current.selection), []);
  const handleCloseOptionPicker = useCallback(() => setPicker(""), []);
  const handleApplyOptionPicker = useCallback((nextOptions: string) => {
    setOptions(nextOptions);
    setPicker("");
    requestAnimationFrame(() => argsInput.current?.focus());
  }, [setOptions]);

  const handleSavePreset = useCallback((name: string) => {
    perform(async () => {
      const cfg = latestRef.current.configuration;
      if (!cfg) return;
      replaceSaved(await save({ ...scope, configuration: { ...cfg, name } }));
      setDraft((old) => ({ ...old, named: name, initialPresetName: name }));
      setPresetResetKey((n) => n + 1);
      toast.show(`已保存配置「${name}」`, { variant: "success" });
    });
  }, [perform, save, scope, replaceSaved, toast]);

  const handleDeletePreset = useCallback(() => {
    const named = latestRef.current.draftNamed;
    if (!named) return;
    perform(async () => {
      replaceSaved(await remove({ ...scope, name: named }));
      setDraft((old) => ({ ...old, named: "" }));
    });
  }, [perform, remove, scope, replaceSaved]);

  const handleShowAllTargets = useCallback(() => showOnlyNew(false), []);
  const handleTargetFilterChange = useCallback((search: string, adapterFilter: Adapter | "all") => {
    updateWorkbenchSession(scopeKey, { targetSearch: search, targetAdapterFilter: adapterFilter });
  }, [scopeKey]);
  const showNew = useCallback(() => {
    setResetFilterToken((n) => n + 1);
    showOnlyNew(true);
    setNav("targets");
    setCompactArea("targets");
  }, []);

  const handleCloseToolchain = useCallback(() => setToolchainOpen(false), []);
  const handleRefreshTools = useCallback(() => {
    setCheckError("");
    const { selection: sel, actual: act } = latestRef.current;
    if (act) autoVerifiedKeys.current.delete(`${scopeKey}:${sel}:${act.id}`);
    reloadTools((n) => n + 1);
  }, [scopeKey]);

  const handleSelectTool = useCallback((id: string) => {
    const { selected: sel, tool: currentToolId } = latestRef.current;
    if (!sel || id === currentToolId) return;
    setCheckError("");
    perform(async () => {
      await selectTool({ ...scope, target: sel, tool: id });
      toolsCacheRef.current.clear();
      setDraft((old) => ({ ...old, tool: id }));
      setConfirmation(undefined);
    }, setCheckError);
  }, [perform, selectTool, scope]);

  const refreshLabel = discovery.busy ? "正在刷新目标" : discovery.failure ? "重试刷新" : "刷新目标";
  const newAvailable = !discovery.busy && !discovery.failure && !viewingNew && all.some((target) => newIds.has(rpc.targetId(target)));
  const primaryShowsNew = newAvailable && !!selected?.operation && !blocked && !confirm;
  const stack = selected ? ADAPTER_LABELS[selected.adapter] : stackNames.join(" / ") || "构建工作台";

  const breadcrumbName = selected?.adapter === "android" && effectiveAndroidSel
    ? `${effectiveAndroidSel.module} · ${effectiveAndroidSel.variant}`
    : selected?.name;

  const toolTone = currentTools?.error || actual?.checkError || actual?.gradleRuntime?.status === "incompatible"
    ? "danger"
    : (exactTools?.value && !actual) || (tools?.issues.length ?? 0) > 0
      ? "warning"
      : actual?.version
        ? "success"
        : undefined;

  const allCommonOptions = useMemo(() => (selected ? commonOptions(selected) : []), [selected]);
  const targetArtifacts = useMemo(() => {
    if (!selected) return [];
    return rememberedArtifacts.filter((a) => a.adapter === selected.adapter && a.project === selected.project && (selected.adapter === "android" || a.targetName === selected.name)).slice(0, 3);
  }, [rememberedArtifacts, selected]);

  return (
    <View
      style={[local.root, { backgroundColor: colors.surface0 }]}
      onLayout={({ nativeEvent: { layout: size } }) => setSize((old) => (old.width === size.width && old.height === size.height ? old : { width: size.width, height: size.height }))}
    >
      <RunsSubscription key={`${scopeKey}:${runsReconnect}`} scope={scope} onSnapshot={handleRunsSnapshot} onStateChange={setRunsState} />

      {/* Top Command Bar */}
      <View style={[local.toolbar, tight && local.toolbarTight, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        <View style={[styles.inline, local.breadcrumb]}>
          {toolbarPrefix ? (
            <>
              {toolbarPrefix}
              {!tight ? <View style={[local.toolbarDivider, { backgroundColor: colors.border }]} /> : null}
            </>
          ) : null}
          {!toolbarPrefix || !tight ? (
            <>
              <Icon name={selected?.adapter === "android" ? "Smartphone" : "Hammer"} size={14} color={colors.accent} />
              <Text numberOfLines={1} style={[styles.label, local.stack, { color: colors.foregroundMuted }]}>{stack}</Text>
              {breadcrumbName ? (
                <>
                  <Icon name="ChevronRight" size={13} color={colors.foregroundMuted} />
                  <Text numberOfLines={1} style={[styles.mono, local.breadcrumbName, { color: colors.foreground }]}>{breadcrumbName}</Text>
                </>
              ) : null}
            </>
          ) : null}
        </View>

        <View style={styles.inline}>
          {selected ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="管理工作区工具链"
              onPress={() => setToolchainOpen(true)}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                local.toolPill,
                {
                  borderColor: toolTone === "danger" ? colors.statusDanger : toolTone === "warning" ? colors.statusWarning : colors.border,
                  backgroundColor: pressed || hovered ? colors.surface2 : colors.surface0,
                },
              ]}
            >
              <View style={[local.statusDot, { backgroundColor: toolTone === "danger" ? colors.statusDanger : toolTone === "warning" ? colors.statusWarning : toolTone === "success" ? colors.statusSuccess : colors.foregroundMuted }]} />
              <Icon name="Wrench" size={12} color={colors.foregroundMuted} />
              <Text numberOfLines={1} style={[styles.label, local.toolPillText, { color: colors.foreground }]}>
                {shortToolPill(actual, toolsLoading, verifying)}
              </Text>
            </Pressable>
          ) : null}

          {compact && compactArea !== "config" && activeRunForTarget ? (
            <StopRunButton
              colors={colors}
              run={activeRunForTarget}
              compactLabel={tight}
              disabled={busy}
              onPress={() => handleStopRun(activeRunForTarget.id)}
            />
          ) : primaryShowsNew ? (
            <Button
              colors={colors}
              primary
              icon={tight ? undefined : "ChevronRight"}
              label="查看新目标"
              onPress={showNew}
            />
          ) : compact && selected && compactArea !== "config" ? (
            <Button
              colors={colors}
              primary
              icon={selected.operation ? "RefreshCw" : "Play"}
              label={selected.operation ? "Sync" : "构建"}
              disabled={!!blocked || !!confirm}
              onPress={() => handleRunAction(selected.operation ? "sync" : "build")}
            />
          ) : null}
        </View>
      </View>

      {/* Compact Mode Area Tabs */}
      {compact ? (
        <PaneHead colors={colors} bar>
          <Tabs fill label="工作区分区">
            <Tab fill colors={colors} label="目标" count={all.length} active={compactArea === "targets"} onPress={() => { setNav("targets"); setCompactArea("targets"); }} />
            <Tab fill colors={colors} label="工作台" active={compactArea === "config"} onPress={() => setCompactArea("config")} />
            <Tab fill colors={colors} label="产物" count={rememberedArtifacts.length || undefined} active={compactArea === "artifacts"} onPress={() => { setNav("artifacts"); setCompactArea("artifacts"); }} />
          </Tabs>
        </PaneHead>
      ) : null}

      {/* Main 2-Column Workspace */}
      <View style={local.upper}>
        {/* Left Navigation Column (Desktop) / Targets & Artifacts Pane (Compact) */}
        <View
          ref={sidebarPaneRef}
          style={[
            styles.pane,
            !compact && { flexBasis: navWidth, flexGrow: 0, flexShrink: 0 },
            { borderColor: colors.border, backgroundColor: colors.surface1 },
            compact && compactArea === "config" && local.hidden,
          ]}
        >
          {!compact ? (
            <PaneHead colors={colors}>
              <Tabs label="构建导航">
                <Tab colors={colors} label="目标" count={all.length} active={nav === "targets"} onPress={() => setNav("targets")} />
                <Tab colors={colors} label="产物" count={rememberedArtifacts.length || undefined} active={nav === "artifacts"} onPress={() => setNav("artifacts")} />
                <Tab colors={colors} label="配置" count={discovery.saved.length || undefined} active={nav === "saved"} onPress={() => setNav("saved")} />
              </Tabs>
              {nav === "targets" ? (
                <Button colors={colors} icon={discovery.failure ? "RotateCcw" : "RefreshCw"} iconOnly label={refreshLabel} disabled={discovery.busy} onPress={() => refresh()} />
              ) : nav === "artifacts" ? (
                <Button colors={colors} icon="RefreshCw" iconOnly label="刷新产物库" onPress={refreshArtifacts} />
              ) : null}
            </PaneHead>
          ) : null}

          {(!compact && nav === "artifacts") || (compact && compactArea === "artifacts") ? (
            <ArtifactsPane
              colors={colors}
              items={rememberedArtifacts}
              busy={!action}
              onlineDevice={onlineDevice}
              onInstall={handleInstallArtifact}
              onReveal={handleRevealArtifact}
              onPin={handlePinArtifact}
              onDelete={handleDeleteArtifact}
              onOpenRun={handleOpenRun}
            />
          ) : nav === "targets" ? (
            <TargetsPane
              colors={colors}
              targets={all}
              hasResult={!!discovery.result}
              notices={notices}
              busyDiscovery={discovery.busy}
              discoveryFailure={discovery.failure}
              newIds={newIds}
              onlyNew={onlyNew}
              resetFilterToken={resetFilterToken}
              selection={selection}
              busy={busy}
              initialSearch={initialSession?.targetSearch}
              initialAdapterFilter={initialSession?.targetAdapterFilter}
              onFilterChange={handleTargetFilterChange}
              onShowAll={handleShowAllTargets}
              onSelectTarget={handleSelectTarget}
            />
          ) : (
            <SavedConfigsPane
              colors={colors}
              saved={discovery.saved}
              activeName={draft.named}
              busy={busy}
              onOpenSaved={openTarget}
            />
          )}
        </View>

        {!compact ? (
          <VerticalResizeHandle
            colors={colors}
            width={navWidth}
            min={minSidebar}
            max={maxSidebar}
            set={setSidebarWidth}
            targetRef={sidebarPaneRef}
            secondaryTargetRef={dockHistoryPaneRef}
            secondaryOffset={7}
            label="调整构建导航栏宽度"
          />
        ) : null}

        {/* Main Control Deck Column */}
        <View style={[styles.pane, compact && compactArea !== "config" && local.hidden]}>
          <Region label="构建控制面板" content={[local.editor, tight && local.editorTight]}>
            {(compact || nav !== "targets") && discovery.failure ? (
              <Notice colors={colors} tone="warning" title="目标刷新失败" action={<Button colors={colors} small label="重试刷新" onPress={() => refresh()} />}>
                {discovery.result ? "保留上次结果。" : discovery.failure}
              </Notice>
            ) : null}
            {actionError ? <Notice colors={colors} tone="danger" title="操作未提交">{actionError}</Notice> : null}
            {blockingNotice ? (
              <Notice
                colors={colors}
                tone="warning"
                title={blockingNotice.title}
                action={blockingNotice.toolAction ? <Button colors={colors} small icon="Wrench" label="切换工具链" onPress={() => setToolchainOpen(true)} /> : undefined}
              >
                {blockingNotice.message}
              </Notice>
            ) : null}
            {discovery.feedback && !discovery.failure && newAvailable ? (
              <Notice
                colors={colors}
                tone="success"
                title="Sync 完成，目标已持久更新"
                action={<Button colors={colors} small label="查看新目标" onPress={showNew} />}
              >
                已发现 {discovery.feedback.added.length} 个新目标{discovery.feedback.limited ? "（结果已截断）" : ""}。
              </Notice>
            ) : null}

            {/* Confirmation Card (only shown when retrying a run whose command/toolchain actually changed) */}
            {confirm ? (
              <View style={[styles.tile, { borderColor: colors.accent, backgroundColor: colors.surface1 }]}>
                <Heading colors={colors}>命令或工具链已变化</Heading>
                <Caption colors={colors}>自上次运行以来，命令或工具配置发生了变化，请核对后再运行。</Caption>
                {confirm.id && current ? <><Caption colors={colors}>原运行</Caption><CommandPreview colors={colors} plan={current.command} /></> : null}
                <CommandPreview colors={colors} plan={confirm.plan.command} />
                <View style={styles.actions}>
                  <Button colors={colors} label="取消" onPress={() => setConfirmation(undefined)} />
                  <Button colors={colors} label="确认运行" primary disabled={!action} onPress={() => perform(() => submitConfirmed(confirm.plan, confirm.id))} />
                </View>
              </View>
            ) : null}

            {selected && selected.adapter === "android" && selected.android && effectiveAndroidSel ? (
              <AndroidDeck
                colors={colors}
                target={selected}
                selection={effectiveAndroidSel}
                onChangeSelection={setAndroidSel}
                devices={devices}
                devicesLoading={devicesLoading}
                onRefreshDevices={refreshDevices}
                onLaunchEmulator={handleLaunchEmulator}
                onStopApp={handleStopAndroidApp}
                activeRun={activeRunForTarget}
                busy={!action}
                blocked={blocked}
                onRunAction={handleRunAction}
                onStopRun={handleStopRun}
                rememberedArtifacts={rememberedArtifacts}
                onInstallArtifact={handleInstallArtifact}
                onRevealArtifact={handleRevealArtifact}
                onPinArtifact={handlePinArtifact}
                onDeleteArtifact={handleDeleteArtifact}
                onOpenRun={handleOpenRun}
                tight={tight}
              />
            ) : selected ? (
              <View style={local.genericDeck}>
                {/* Target Header */}
                <View style={local.targetHeading}>
                  <Icon name={selected.operation ? "RefreshCw" : "Box"} size={16} color={colors.accent} />
                  <View style={local.rowBody}>
                    <Text accessibilityRole="header" selectable style={[styles.wrapText, styles.mono, local.targetName, { color: colors.foreground }]}>{selected.name}</Text>
                    <Caption colors={colors}>{selected.source} · {projectLabel(selected)}</Caption>
                  </View>
                  <Badge colors={colors}>{selected.operation ? "探测 / Sync" : "构建目标"}</Badge>
                </View>

                {/* Quick Lifecycle Action Bar (Consistent across all adapters!) */}
                <View style={[local.actionBar, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
                  {activeRunForTarget ? (
                    <StopRunButton
                      colors={colors}
                      run={activeRunForTarget}
                      disabled={busy}
                      onPress={() => handleStopRun(activeRunForTarget.id)}
                    />
                  ) : (
                    <Button
                      colors={colors}
                      primary
                      icon={selected.operation ? "RefreshCw" : "Hammer"}
                      label={selected.operation ? (selected.adapter === "cmake" ? "Configure" : "Sync") : "构建"}
                      disabled={!!blocked || !!confirm}
                      onPress={() => handleRunAction(selected.operation ? "sync" : "build")}
                    />
                  )}
                  {selected.supportsClean && !selected.operation ? (
                    <Button
                      colors={colors}
                      icon="Trash2"
                      label="Clean"
                      disabled={!!blocked || !!confirm || !!activeRunForTarget}
                      onPress={() => handleRunAction("clean")}
                    />
                  ) : null}
                </View>

                {/* Recent Remembered Artifacts for this target */}
                {targetArtifacts.length > 0 ? (
                  <View style={[styles.tile, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
                    <View style={styles.inline}>
                      <Icon name="PackageCheck" size={14} color={colors.accent} />
                      <Heading colors={colors}>最近产物</Heading>
                    </View>
                    {targetArtifacts.map((item) => (
                      <ArtifactCard
                        key={item.id}
                        colors={colors}
                        item={item}
                        busy={!action}
                        compact
                        onlineDevice={onlineDevice}
                        onInstall={handleInstallArtifact}
                        onReveal={handleRevealArtifact}
                        onPin={handlePinArtifact}
                        onDelete={handleDeleteArtifact}
                        onOpenRun={handleOpenRun}
                      />
                    ))}
                  </View>
                ) : null}
              </View>
            ) : (
              <Caption colors={colors}>{discovery.busy ? "正在扫描工作区项目…" : selection ? "原目标已失效，请从左侧重新选择。" : "从目标列表选择要构建的项目或任务。"}</Caption>
            )}

            {/* Shared Options, Extra Artifact Paths & Command Preview across Android and all adapters */}
            {selected ? (
              <BuildOptionsSection
                colors={colors}
                allCommonOptions={allCommonOptions}
                options={options}
                optionsPlaceholder={selected.adapter === "android" ? "如：-Pchannel=staging --max-workers 4" : "留空使用项目默认值"}
                optionsError={parsed.error ?? (currentPreview?.field === "options" ? currentPreview.error : undefined)}
                suggestedOptions={selected.adapter === "android" ? undefined : suggestedOptions}
                onChangeOptions={setOptions}
                argsInput={argsInput}
                onOpenOptionPicker={handleOpenOptionPicker}
                initialPresetName={draft.initialPresetName}
                presetResetKey={presetResetKey}
                presetPlaceholder={selected.adapter === "android" ? "如：App Debug 离线" : "如：本地 Release"}
                canSavePresetBase={action && !!plan && !!configuration}
                onSavePreset={handleSavePreset}
                savedPresetName={draft.named}
                onDeletePreset={draft.named ? handleDeletePreset : undefined}
                artifactsDraft={draft.artifacts}
                artifactsCount={artifacts.length}
                artifactsError={pathError}
                expandedArtifacts={expandedArtifacts}
                onToggleArtifacts={handleToggleArtifacts}
                onChangeArtifacts={setArtifactsDraft}
                planCommand={displayPlan?.command}
                busy={!action}
                tight={tight}
              />
            ) : null}
          </Region>
        </View>
      </View>

      {/* Modals (zero-mount when closed) */}
      {selected && picker === selection && allCommonOptions.length > 4 ? (
        <OptionPicker
          key={selection}
          colors={colors}
          target={selected}
          context={`${ADAPTER_LABELS[selected.adapter]} · ${selected.operation ? "同步" : "构建"}`}
          currentOptions={options}
          close={handleCloseOptionPicker}
          apply={handleApplyOptionPicker}
        />
      ) : null}

      {toolchainOpen ? (
        <ToolchainModal
          open={toolchainOpen}
          close={handleCloseToolchain}
          colors={colors}
          tools={tools}
          toolId={tool}
          actual={actual}
          error={currentTools?.error}
          checkError={checkError}
          busy={busy}
          verifying={verifying}
          onRefresh={handleRefreshTools}
          onVerify={checkToolManually}
          onSelect={handleSelectTool}
        />
      ) : null}

      {/* Resizable Bottom Run Dock */}
      <ResizeHandle colors={colors} height={dock} min={minDock} max={maxDock} set={setDockHeight} targetRef={dockPaneRef} />
      <RunDock
        colors={colors}
        scope={scope}
        scopeKey={scopeKey}
        height={dock}
        navWidth={compact ? navWidth : navWidth + 7}
        tight={tight}
        runs={runs}
        id={runId}
        tab={detailTab}
        setTab={setDetailTab}
        runsState={runsState}
        reconnectRuns={reconnectRuns}
        busy={!action}
        rememberedArtifacts={rememberedArtifacts}
        onlineDevice={onlineDevice}
        select={handleSelectRun}
        retry={retryRun}
        stop={handleStopSelectedRun}
        onInstallArtifact={handleInstallArtifact}
        onRevealArtifact={handleRevealArtifact}
        onPinArtifact={handlePinArtifact}
        onDeleteArtifact={handleDeleteArtifact}
        containerRef={dockPaneRef}
        historyPaneRef={dockHistoryPaneRef}
      />
    </View>
  );
}

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden" },
  toolbar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingHorizontal: 12, paddingVertical: 5, minHeight: 46, flexShrink: 0, borderBottomWidth: 1, flexWrap: "wrap" },
  toolbarTight: { paddingHorizontal: 7, gap: 6 },
  toolbarDivider: { width: 1, height: 18, flexShrink: 0 },
  breadcrumb: { flex: 1 },
  stack: { flexShrink: 0 },
  breadcrumbName: { flexShrink: 1, minWidth: 0, fontWeight: "700" },
  toolPill: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderRadius: 6, height: 30, paddingHorizontal: 8, maxWidth: 210 },
  toolPillText: { fontSize: 12, fontWeight: "500", flexShrink: 1 },
  statusDot: { width: 7, height: 7, borderRadius: 4, flexShrink: 0 },
  upper: { flex: 1, minHeight: 0, flexDirection: "row" },
  hidden: { display: "none" },
  rowBody: { flex: 1, minWidth: 0, gap: 1 },
  editor: { padding: 12, gap: 10 },
  editorTight: { padding: 8, gap: 8 },
  genericDeck: { gap: 10 },
  actionBar: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, padding: 8, borderRadius: 6, borderWidth: 1 },
  targetHeading: { flexDirection: "row", alignItems: "flex-start", gap: 7 },
  targetName: { fontSize: 15, lineHeight: 20, fontWeight: "700" },
});
