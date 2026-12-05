import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { TextInput } from "react-native";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import type { PluginSubscriptionState, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, Loading, useToast } from "@getpaseo/plugin/client/ui";
import { formatArguments, parseArguments } from "../shared/arguments";
import * as rpc from "../shared/contracts";
import type { ActionKind, AndroidDeviceSnapshot, AndroidSelection, Command, Configuration, RememberedArtifact, Run, Saved, Target } from "../shared/contracts";
import { subscribeRunFocus } from "./focus-store";
import { Badge, Button, Caption, Chip, Choice, CommandPreview, Field, Heading, Notice, PaneHead, Region, Tab, Tabs, errorMessage, formatElapsed, formatRelativeTime, styles } from "./panel-ui.tsx";
import { ResizeHandle, RunDock } from "./run-dock.tsx";
import type { DetailTab } from "./run-dock.tsx";
import { defaultTool, limitDock, ProbeCompletions } from "./workbench-state";
import { useDiscovery } from "./use-discovery";
import { commonOptions, hasFlagToken, toggleFlagToken } from "./common-options";
import { OptionPicker } from "./option-picker.tsx";
import { ToolchainModal, type ToolList } from "./toolchain-modal.tsx";
import { ArtifactsPane, ArtifactCard } from "./artifacts-pane.tsx";
import { AndroidDeck } from "./android-deck.tsx";

type Plan = { command: Command; fingerprint: string };
type NavTab = "targets" | "artifacts" | "saved";
type CompactArea = "targets" | "config" | "artifacts";

const family: Record<rpc.Adapter, string> = {
  android: "Android",
  npm: "npm",
  pnpm: "pnpm",
  cargo: "Cargo",
  cmake: "CMake",
  tauri: "Tauri",
  gradle: "Gradle",
  xcode: "Xcode",
};
const projectLabel = (target: rpc.TargetKey) => `${family[target.adapter]} · ${target.project === "." ? "根目录" : target.project}`;

function optionInput(text: string) {
  try {
    const argv = parseArguments(text);
    if (!rpc.config.shape.options.safeParse(argv).success) return { error: "最多 64 个选项，每项不超过 4096 字符，且不能包含控制字符。" };
    return { argv };
  } catch (error) { return { error: errorMessage(error) }; }
}

const blank = {
  options: "",
  artifacts: "",
  name: "",
  named: "",
  tool: undefined as string | undefined,
  optionsTouched: false,
};

type PersistedTabState = {
  selection?: string;
  android?: AndroidSelection;
  dockHeight?: number;
};

function readTabState(raw: unknown): PersistedTabState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const selection = typeof obj.selection === "string" ? obj.selection : undefined;
  const dockHeight = typeof obj.dockHeight === "number" && Number.isFinite(obj.dockHeight) ? obj.dockHeight : undefined;
  const parsedAndroid = rpc.androidSelection.safeParse(obj.android);
  return { selection, dockHeight, android: parsedAndroid.success ? parsedAndroid.data : undefined };
}

function shortToolPill(candidate?: rpc.Candidate, loading?: boolean, verifying?: boolean): string {
  if (!candidate) return loading ? "读取工具链…" : "选择工具链";
  if (verifying) return "检查工具中…";
  if (candidate.gradleRuntime?.status === "incompatible") return "JDK 不兼容";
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

function RunsSubscription({ workspaceId, onSnapshot, onStateChange }: {
  workspaceId: string;
  onSnapshot(runs: Run[]): void;
  onStateChange(state: PluginSubscriptionState): void;
}) {
  const state = useSubscription(rpc.watchRuns, { workspaceId }, (event) => {
    onSnapshot(event.runs);
  });
  useEffect(() => {
    onStateChange(state);
  }, [state, onStateChange]);
  return null;
}

export function BuildPanel(props: PluginWorkspacePanelProps) {
  return <Workbench key={JSON.stringify([props.host.id, props.workspaceId])} {...props} />;
}

function Workbench({ workspaceId, layout, theme: { colors }, tab }: PluginWorkspacePanelProps) {
  const toast = useToast();
  const initialTabState = useRef<PersistedTabState>(readTabState(tab?.state)).current;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const lastSavedTabState = useRef(JSON.stringify({
    selection: initialTabState.selection ?? null,
    android: initialTabState.android ?? null,
    dockHeight: initialTabState.dockHeight ?? null,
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

  const discovery = useDiscovery(workspaceId);
  const { refresh } = discovery;

  const [runs, setRuns] = useState<Run[]>([]);
  const [runsState, setRunsState] = useState<PluginSubscriptionState>({ status: "connecting" });
  const [runsReconnect, setRunsReconnect] = useState(0);
  const completions = useRef(new ProbeCompletions());
  const finishedSuccessIds = useRef(new Set<string>());
  const [runId, setRunId] = useState("");
  const [detailTab, setDetailTab] = useState<DetailTab>("output");
  const connection = runsState.status === "error" ? errorMessage(runsState.error) : "";

  const [selection, select] = useState(initialTabState.selection ?? "");
  const [search, setSearch] = useState("");
  const [adapterFilter, setAdapterFilter] = useState<rpc.Adapter | "all">("all");
  const [onlyNew, showOnlyNew] = useState(false);
  const [nav, setNav] = useState<NavTab>("targets");
  const [compactArea, setCompactArea] = useState<CompactArea>("config");
  const [draft, setDraft] = useState(blank);
  const [androidSel, setAndroidSel] = useState<AndroidSelection | undefined>(initialTabState.android);
  const [expandedArtifacts, setExpandedArtifacts] = useState(false);
  const [showGenericPreview, setShowGenericPreview] = useState(false);
  const [picker, setPicker] = useState("");
  const [toolchainOpen, setToolchainOpen] = useState(false);
  const argsInput = useRef<TextInput>(null);

  const [toolRevision, reloadTools] = useState(0);
  const [automaticTool, setAutomaticTool] = useState<{ selection: string; id: string }>();
  const [available, setAvailable] = useState<{ selection: string; key: string; value?: ToolList; error?: string }>();
  const [checkError, setCheckError] = useState("");
  const [verifying, setVerifying] = useState(false);
  const verifyingRef = useRef(false);
  const autoVerifiedKeys = useRef(new Set<string>());
  const aliveWorkspace = useRef(workspaceId);
  aliveWorkspace.current = workspaceId;

  const [preview, setPreview] = useState<{ selection: string; key: string; plan?: Plan; error?: string; field?: "options" | "artifacts" }>();
  const [confirmation, setConfirmation] = useState<{ key?: string; plan: Plan; id?: string }>();
  const [actionError, setActionError] = useState("");
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);

  const [devices, setDevices] = useState<AndroidDeviceSnapshot>();
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [rememberedArtifacts, setRememberedArtifacts] = useState<RememberedArtifact[]>([]);

  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const [dockHeight, setDockHeight] = useState<number | undefined>(initialTabState.dockHeight);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const compact = layout.compact || (width > 0 && width <= 860);
  const tight = width > 0 && width <= 530;
  const navWidth = compact ? Math.max(114, Math.min(180, Math.round(width * 0.36))) : Math.max(242, Math.min(340, Math.round(width * 0.27)));
  const upperAndDock = Math.max(0, height - 54 - (compact ? 37 : 0));
  const minDock = Math.min(116, Math.floor(upperAndDock * 0.45));
  const maxDock = Math.max(minDock, Math.min(Math.floor(upperAndDock * 0.68), upperAndDock - 150));
  const dock = limitDock(dockHeight ?? (height <= 560 ? 132 : limitDock(Math.round(height * 0.33), 168, 300)), minDock, maxDock);

  const all = useMemo(() => discovery.result?.targets ?? [], [discovery.result]);
  const hasAndroid = useMemo(() => all.some((t) => t.adapter === "android"), [all]);
  const selected = all.find((item) => rpc.targetId(item) === selection);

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

  // Persist tab state only when serialized values actually change (avoid tab reference feedback loop)
  useEffect(() => {
    const next = {
      selection: selection || null,
      android: effectiveAndroidSel ?? null,
      dockHeight: dockHeight ?? null,
    };
    const serialized = JSON.stringify(next);
    if (serialized === lastSavedTabState.current) return;
    lastSavedTabState.current = serialized;
    try {
      tabRef.current?.setState(next);
    } catch { /* Host tab persistence is best-effort. */ }
  }, [selection, effectiveAndroidSel, dockHeight]);

  // Live 1s elapsed timer only when at least one run is active
  const hasLiveRun = useMemo(() => runs.some((r) => rpc.live(r.status)), [runs]);
  useEffect(() => {
    if (!hasLiveRun) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasLiveRun]);

  // Load remembered artifacts
  const refreshArtifacts = useCallback(() => {
    void getArtifactsList({ workspaceId }).then(
      (list) => setRememberedArtifacts(list),
      () => { /* Non-fatal */ },
    );
  }, [getArtifactsList, workspaceId]);

  useEffect(() => { refreshArtifacts(); }, [refreshArtifacts]);

  // Load Android devices when workspace has Android project or APK artifacts
  const refreshDevices = useCallback(() => {
    setDevicesLoading(true);
    void getAndroidDevices({ workspaceId }).then(
      (snap) => setDevices(snap),
      () => { /* Ignore */ },
    ).finally(() => setDevicesLoading(false));
  }, [getAndroidDevices, workspaceId]);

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
  const actual = tools?.candidates.find((item) => item.id === tool);
  const suggestedOptions = actual?.probeOptions?.length ? formatArguments(actual.probeOptions) : "";
  const options = draft.optionsTouched ? draft.options : suggestedOptions;
  const parsed = useMemo(() => optionInput(options), [options]);
  const artifacts = useMemo(() => draft.artifacts.split("\n").map((line) => line.trim()).filter(Boolean), [draft.artifacts]);
  const artifactError = !rpc.config.shape.artifacts.safeParse(artifacts).success ? "最多 8 条产物路径，每条不超过 1024 字符。" : undefined;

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
  const planKey = configuration && JSON.stringify([toolsKey, configuration]);
  const currentPreview = preview?.key === planKey ? preview : undefined;
  const plan = currentPreview?.plan;
  const displayPlan = currentPreview?.plan ?? (preview?.selection === selection ? preview.plan : undefined);
  const pathError = artifactError ?? (currentPreview?.field === "artifacts" ? currentPreview.error : undefined);
  const previewError = currentPreview?.field ? undefined : currentPreview?.error;
  const confirm = confirmation && (confirmation.id ? confirmation.id === runId : confirmation.key === planKey && !!planKey) ? confirmation : undefined;
  const current = runs.find((row) => row.id === runId);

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
    if (previewError) return { title: "当前不可执行", message: previewError, toolAction: false };
    return undefined;
  }, [selected, actionError, confirm, connection, currentTools?.error, exactTools?.value, actual, tool, previewError]);

  // Handle runs snapshot + auto-refresh discovery on probe/sync completion + auto-refresh artifacts on build success
  const handleRunsSnapshot = useCallback((rows: Run[]) => {
    setRuns(rows);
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
  }, [refresh, refreshArtifacts]);

  const reconnectRuns = useCallback(() => {
    setRunsState({ status: "connecting" });
    setRunsReconnect((n) => n + 1);
  }, []);

  const mountedWorkspace = useRef(workspaceId);
  useEffect(() => {
    if (mountedWorkspace.current === workspaceId) return;
    mountedWorkspace.current = workspaceId;
    completions.current = new ProbeCompletions();
    finishedSuccessIds.current = new Set();
    autoVerifiedKeys.current = new Set();
    setRuns([]);
    setRunId("");
    setRunsState({ status: "connecting" });
  }, [workspaceId]);

  useEffect(() => subscribeRunFocus(workspaceId, (targetRunId) => {
    setRunId(targetRunId);
    setDetailTab("output");
    setConfirmation(undefined);
  }), [workspaceId]);

  useEffect(() => { if (pathError) setExpandedArtifacts(true); }, [pathError]);

  // Fetch tools for selected target
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    getTools({ workspaceId, target: selected }).then((value) => {
      if (cancelled) return;
      setAvailable({ selection, key: toolsKey, value });
      const id = defaultTool(value.candidates, value.selected);
      if (id) setAutomaticTool((old) => (old?.selection === selection ? old : { selection, id }));
    }, (error) => { if (!cancelled) setAvailable({ selection, key: toolsKey, error: errorMessage(error) }); });
    return () => { cancelled = true; };
  }, [selected, selection, getTools, workspaceId, toolsKey]);

  // Seamless auto-verify: verify compatible tool automatically in background so user never hits manual verify wall
  useEffect(() => {
    if (!selected || !actual || actual.version || actual.gradleRuntime?.status === "incompatible" || verifyingRef.current || hasLiveRun || lock.current) return;
    const autoKey = `${workspaceId}:${selection}:${actual.id}`;
    if (autoVerifiedKeys.current.has(autoKey)) return;
    autoVerifiedKeys.current.add(autoKey);
    const targetWorkspace = workspaceId;
    verifyingRef.current = true;
    setVerifying(true);
    setCheckError("");
    void verify({ workspaceId, configuration: { target: selected, tool: actual.id, options: [], artifacts: [] } })
      .then(() => {
        if (aliveWorkspace.current === targetWorkspace) reloadTools((n) => n + 1);
      }, (error) => {
        if (aliveWorkspace.current === targetWorkspace) setCheckError(errorMessage(error));
      })
      .finally(() => {
        verifyingRef.current = false;
        if (aliveWorkspace.current === targetWorkspace) setVerifying(false);
      });
  }, [selected, actual, workspaceId, selection, hasLiveRun, verify]);

  // Fetch debounced command preview
  useEffect(() => {
    if (!configuration || !planKey || actual?.gradleRuntime?.status === "incompatible") return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void getPreview({ workspaceId, configuration }).then((result) => {
        if (!cancelled) setPreview(result.kind === "invalid" ? { selection, key: planKey, error: result.message, field: result.field } : { selection, key: planKey, plan: result });
      }, (error) => { if (!cancelled) setPreview({ selection, key: planKey, error: errorMessage(error) }); });
    }, 180);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [configuration, planKey, selection, actual?.gradleRuntime?.status, getPreview, workspaceId]);

  function perform(task: () => Promise<void>, onError = (message: string) => { setActionError(message); setCompactArea("config"); }) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setActionError("");
    void task().catch((error) => onError(errorMessage(error))).finally(() => { lock.current = false; setBusy(false); });
  }

  function submitted(run: Run) {
    completions.current.watch(run);
    setRuns((rows) => [run, ...rows.filter((row) => row.id !== run.id)]);
    setConfirmation(undefined);
    setRunId(run.id);
    setDetailTab("output");
  }

  async function executeAction(actionKind?: ActionKind) {
    if (!selected || !actual) return;
    const nextConfig = buildConfiguration(actionKind);
    if (!nextConfig) return;
    // Ensure tool is verified automatically before starting
    if (!actual.version) {
      await verify({ workspaceId, configuration: { target: selected, tool: actual.id, options: [], artifacts: [] } });
      reloadTools((n) => n + 1);
    }
    const freshPreview = await getPreview({ workspaceId, configuration: nextConfig });
    if (freshPreview.kind === "invalid") {
      throw new Error(freshPreview.message);
    }
    const result = await start({ workspaceId, configuration: nextConfig, fingerprint: freshPreview.fingerprint });
    if (result.kind === "changed") {
      setConfirmation({ key: planKey, plan: result });
      return;
    }
    submitted(result.run);
  }

  async function submitConfirmed(next: Plan, id?: string) {
    const result = id
      ? await retry({ workspaceId, id, fingerprint: next.fingerprint })
      : configuration && await start({ workspaceId, configuration, fingerprint: next.fingerprint });
    if (!result) return;
    if (result.kind === "changed") { setConfirmation({ key: planKey, plan: result, id }); return; }
    submitted(result.run);
  }

  function changeDraft(update: Partial<typeof blank>) {
    if (lock.current) return;
    setDraft((old) => ({ ...old, ...update }));
    setConfirmation(undefined);
    setActionError("");
  }

  function openTarget(target: Target | Saved["target"], saved?: Saved) {
    if (lock.current) return;
    if (!saved && selection === rpc.targetId(target)) { setCompactArea("config"); return; }
    if (selection !== rpc.targetId(target)) setAutomaticTool(undefined);
    setPicker("");
    select(rpc.targetId(target));
    setCheckError("");
    setActionError("");
    setConfirmation(undefined);
    setDraft(saved ? {
      tool: saved.tool,
      options: formatArguments(saved.options),
      artifacts: saved.artifacts.join("\n"),
      name: saved.name,
      named: saved.name,
      optionsTouched: true,
    } : blank);
    if (saved?.android) setAndroidSel(saved.android);
    setExpandedArtifacts(false);
    if (saved) setSearch("");
    if (saved || !("operation" in target) || target.operation !== "probe") showOnlyNew(false);
    setCompactArea("config");
  }

  function checkToolManually() {
    if (!selected || !actual) return;
    setCheckError("");
    perform(async () => {
      try {
        await verify({ workspaceId, configuration: { target: selected, tool, options: [], artifacts: [] } });
        toast.show("工具链检查通过", { variant: "success" });
      } finally {
        reloadTools((n) => n + 1);
      }
    }, setCheckError);
  }

  function retryRun() {
    if (!current) return;
    perform(async () => {
      const result = await retry({ workspaceId, id: current.id });
      if (result.kind === "started") submitted(result.run);
      else { setConfirmation({ id: current.id, plan: result }); setCompactArea("config"); }
    });
  }

  function handleStopRun(id: string) {
    perform(async () => { await stop({ workspaceId, id }); });
  }

  function handleLaunchEmulator(avd: string) {
    perform(async () => {
      const res = await launchEmulator({ workspaceId, avd });
      toast.show(res.message, { variant: "info" });
    });
  }

  function handleStopAndroidApp(deviceSerial: string, applicationId: string) {
    perform(async () => {
      const res = await stopAndroidApp({ workspaceId, deviceSerial, applicationId });
      toast.show(res.message, { variant: "success" });
    });
  }

  function handleInstallArtifact(item: RememberedArtifact, launchApp: boolean) {
    if (!onlineDevice) {
      toast.error("请先连接 Android 设备或启动模拟器");
      return;
    }
    perform(async () => {
      const res = await installArtifact({ workspaceId, id: item.id, deviceSerial: onlineDevice.serial, launch: launchApp });
      submitted(res.run);
      toast.show(launchApp ? `正在安装并启动 ${item.name}` : `正在安装 ${item.name}`, { variant: "info" });
    });
  }

  function handleRevealArtifact(item: RememberedArtifact) {
    perform(async () => {
      const res = await revealArtifact({ workspaceId, id: item.id });
      if (!res.revealed) toast.show(`产物位置：${res.path}`, { variant: "info" });
    });
  }

  function handlePinArtifact(item: RememberedArtifact) {
    perform(async () => {
      const next = await updateArtifact({ workspaceId, id: item.id, pinned: !item.pinned });
      setRememberedArtifacts(next);
      toast.show(item.pinned ? "已取消固定" : "已固定该产物（不会被自动淘汰）", { variant: "success" });
    });
  }

  function handleDeleteArtifact(item: RememberedArtifact) {
    perform(async () => {
      const next = await deleteArtifact({ workspaceId, id: item.id });
      setRememberedArtifacts(next);
      toast.show("已删除产物记录", { variant: "info" });
    });
  }

  const view = useMemo(() => {
    const ids = new Set(discovery.feedback?.added);
    const stacks = new Set<rpc.Adapter>();
    const buildProjects = new Set(all.filter((item) => !item.operation).map(projectLabel));
    const groups = new Map<string, Target[]>();
    const viewingNew = onlyNew && all.some((target) => ids.has(rpc.targetId(target)));
    const query = search.trim().toLowerCase();
    for (const target of all) {
      stacks.add(target.adapter);
      if (adapterFilter !== "all" && target.adapter !== adapterFilter) continue;
      const group = projectLabel(target);
      if (viewingNew && !ids.has(rpc.targetId(target))) continue;
      if (!`${group} ${target.name} ${target.source}`.toLowerCase().includes(query)) continue;
      const rows = groups.get(group) ?? [];
      rows.push(target);
      groups.set(group, rows);
    }
    return { ids, adapters: [...stacks], stacks: [...stacks].map((s) => family[s]), buildProjects, groups, viewingNew };
  }, [all, search, onlyNew, adapterFilter, discovery.feedback]);

  const setOptions = (value: string) => changeDraft({ options: value, optionsTouched: true });
  const nameError = draft.name.trim().length > 64 ? "配置名称最多 64 个字符。" : undefined;
  const refreshLabel = discovery.busy ? "正在刷新目标" : discovery.failure ? "重试刷新" : "刷新目标";
  const newAvailable = !discovery.busy && !discovery.failure && !view.viewingNew && all.some((target) => view.ids.has(rpc.targetId(target)));
  const showNew = () => { setSearch(""); setAdapterFilter("all"); showOnlyNew(true); setNav("targets"); setCompactArea("targets"); };
  const primaryShowsNew = newAvailable && !!selected?.operation && !blocked && !confirm;
  const stack = selected ? family[selected.adapter] : view.stacks.join(" / ") || "构建工作台";

  const breadcrumbName = selected?.adapter === "android" && effectiveAndroidSel
    ? `${effectiveAndroidSel.module} · ${effectiveAndroidSel.variant}`
    : selected?.name;

  const toolTone = currentTools?.error || actual?.gradleRuntime?.status === "incompatible"
    ? "danger"
    : (exactTools?.value && !actual) || (tools?.issues.length ?? 0) > 0
      ? "warning"
      : actual?.version
        ? "success"
        : undefined;

  const allCommonOptions = useMemo(() => (selected ? commonOptions(selected) : []), [selected]);
  const genericQuickOptions = useMemo(() => allCommonOptions.slice(0, 4), [allCommonOptions]);
  const targetArtifacts = useMemo(() => {
    if (!selected) return [];
    return rememberedArtifacts.filter((a) => a.adapter === selected.adapter && a.project === selected.project && (selected.adapter === "android" || a.targetName === selected.name)).slice(0, 3);
  }, [rememberedArtifacts, selected]);

  const activeElapsedMs = activeRunForTarget?.startedAt ? Math.max(0, nowMs - activeRunForTarget.startedAt) : 0;

  return (
    <View
      style={[local.root, { backgroundColor: colors.surface0 }]}
      onLayout={({ nativeEvent: { layout: size } }) => setSize((old) => (old.width === size.width && old.height === size.height ? old : { width: size.width, height: size.height }))}
    >
      <RunsSubscription key={`${workspaceId}:${runsReconnect}`} workspaceId={workspaceId} onSnapshot={handleRunsSnapshot} onStateChange={setRunsState} />

      {/* Top Command Bar */}
      <View style={[local.toolbar, tight && local.toolbarTight, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        <View style={[styles.inline, local.breadcrumb]}>
          <Icon name={selected?.adapter === "android" ? "Smartphone" : "Hammer"} size={14} color={colors.accent} />
          <Text numberOfLines={1} style={[styles.label, local.stack, { color: colors.foregroundMuted }]}>{stack}</Text>
          {breadcrumbName ? (
            <>
              <Icon name="ChevronRight" size={13} color={colors.foregroundMuted} />
              <Text numberOfLines={1} style={[styles.mono, local.breadcrumbName, { color: colors.foreground }]}>{breadcrumbName}</Text>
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
            <Button
              colors={colors}
              danger
              icon="Square"
              label={tight ? formatElapsed(activeElapsedMs) : `停止 (${formatElapsed(activeElapsedMs)})`}
              disabled={busy || activeRunForTarget.status === "stopping"}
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
              onPress={() => perform(() => executeAction(selected.operation ? "sync" : "build"))}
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
          style={[
            styles.pane,
            !compact && [styles.frame, { flexBasis: navWidth, flexGrow: 0, flexShrink: 0 }],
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
              onOpenRun={(id) => { setRunId(id); setDetailTab("output"); }}
            />
          ) : nav === "targets" ? (
            <>
              <View style={local.search}>
                <Field colors={colors} label="搜索任务或路径" hideLabel icon="Search" clearable value={search} set={setSearch} placeholder="搜索目标、模块或路径" />
                {view.adapters.length > 1 ? (
                  <View style={styles.actions}>
                    <Chip colors={colors} label="全部" active={adapterFilter === "all"} onPress={() => setAdapterFilter("all")} />
                    {view.adapters.map((ad) => (
                      <Chip key={ad} colors={colors} label={family[ad]} active={adapterFilter === ad} onPress={() => setAdapterFilter(ad)} />
                    ))}
                  </View>
                ) : null}
              </View>
              <Region key={view.viewingNew ? "new" : "all"} label="目标列表" content={local.navContent}>
                {discovery.busy && !discovery.result ? <Loading /> : null}
                {discovery.failure ? <Notice colors={colors} tone="warning" title="目标刷新失败">{discovery.result ? "保留上次结果。\n" : ""}{discovery.failure}</Notice> : null}
                {view.viewingNew ? <View style={styles.actions}><Button colors={colors} small label="显示全部目标" onPress={() => showOnlyNew(false)} /></View> : null}
                {view.groups.size === 0 && discovery.result ? <Caption colors={colors}>没有匹配的目标。</Caption> : null}
                {[...view.groups].map(([group, rows]) => (
                  <View key={group} style={local.group}>
                    <Text style={[styles.wrapText, local.groupLabel, { color: colors.foregroundMuted }]}>{group}</Text>
                    {rows.map((target) => {
                      const id = rpc.targetId(target);
                      const isAndroidTarget = target.adapter === "android" && target.android;
                      const appCount = isAndroidTarget ? target.android!.modules.filter((m) => m.kind === "application").length : 0;
                      return (
                        <Choice key={id} colors={colors} label={target.name} active={id === selection} disabled={busy} onPress={() => openTarget(target)}>
                          <Icon name={isAndroidTarget ? "Smartphone" : target.operation ? "RefreshCw" : "Box"} size={14} color={colors.accent} />
                          <View style={local.rowBody}>
                            <Text style={[styles.wrapText, styles.mono, local.rowTitle, { color: colors.foreground }]}>
                              {isAndroidTarget ? `${target.android!.defaultModule ?? "Android"} · ${target.android!.modules.length} 模块` : target.name}
                            </Text>
                            <Caption colors={colors}>
                              {isAndroidTarget
                                ? `${appCount} 个 App 模块${target.android!.syncedAt ? ` · 已同步` : ""}`
                                : target.gradleSync?.syncedAt
                                  ? `${target.source} · ${target.gradleSync.stale ? "建议重新 Sync" : `已同步 ${formatRelativeTime(target.gradleSync.syncedAt)}`}`
                                  : target.source}
                            </Caption>
                          </View>
                          {view.ids.has(id) ? <Badge colors={colors} tone="success" top>新</Badge>
                            : isAndroidTarget && target.android!.stale ? <Badge colors={colors} tone="warning" top>变更</Badge>
                              : target.gradleSync?.stale ? <Badge colors={colors} tone="warning" top>变更</Badge>
                                : null}
                        </Choice>
                      );
                    })}
                  </View>
                ))}
                {discovery.result?.notices.map((msg, i) => <Caption key={i} colors={colors} tone="warning">{msg}</Caption>)}
              </Region>
            </>
          ) : (
            <Region label="已保存配置列表" content={local.navContent}>
              {discovery.saved.length ? discovery.saved.map((item) => (
                <Choice key={item.name} colors={colors} active={draft.named === item.name} disabled={busy} onPress={() => openTarget(item.target, item)}>
                  <Icon name="Save" size={14} color={colors.accent} />
                  <View style={local.rowBody}>
                    <Text style={[styles.wrapText, styles.label, local.rowTitle, { color: colors.foreground }]}>{item.name}</Text>
                    <Caption colors={colors}>
                      {projectLabel(item.target)} · {item.android ? `${item.android.module} (${item.android.variant})` : item.target.name}
                    </Caption>
                  </View>
                </Choice>
              )) : <Caption colors={colors}>没有保存的配置。在工作台配置中填入名称即可保存常用预设。</Caption>}
            </Region>
          )}
        </View>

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
                elapsedMs={activeElapsedMs}
                busy={!action}
                blocked={blocked}
                options={options}
                optionsError={parsed.error ?? (currentPreview?.field === "options" ? currentPreview.error : undefined)}
                onChangeOptions={setOptions}
                argsInput={argsInput}
                onOpenOptionPicker={() => setPicker(selection)}
                presetName={draft.name}
                presetNameError={nameError}
                onChangePresetName={(value) => changeDraft({ name: value })}
                canSavePreset={action && !!plan && !!configuration && !!draft.name.trim() && !nameError}
                onSavePreset={() => perform(async () => {
                  if (!configuration) return;
                  const name = draft.name.trim();
                  discovery.replaceSaved(await save({ workspaceId, configuration: { ...configuration, name } }));
                  setDraft((old) => ({ ...old, named: name, name }));
                  toast.show(`已保存配置「${name}」`, { variant: "success" });
                })}
                planCommand={displayPlan?.command}
                onRunAction={(act) => perform(() => executeAction(act))}
                onStopRun={handleStopRun}
                rememberedArtifacts={rememberedArtifacts}
                onInstallArtifact={handleInstallArtifact}
                onRevealArtifact={handleRevealArtifact}
                onPinArtifact={handlePinArtifact}
                onDeleteArtifact={handleDeleteArtifact}
                onOpenRun={(id) => { setRunId(id); setDetailTab("output"); }}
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
                    <Button
                      colors={colors}
                      danger
                      icon="Square"
                      label={`停止 (${formatElapsed(activeElapsedMs)})`}
                      disabled={busy || activeRunForTarget.status === "stopping"}
                      onPress={() => handleStopRun(activeRunForTarget.id)}
                    />
                  ) : (
                    <Button
                      colors={colors}
                      primary
                      icon={selected.operation ? "RefreshCw" : "Hammer"}
                      label={selected.operation ? (selected.adapter === "cmake" ? "Configure" : "Sync") : "构建"}
                      disabled={!!blocked || !!confirm}
                      onPress={() => perform(() => executeAction(selected.operation ? "sync" : "build"))}
                    />
                  )}
                  {selected.supportsClean && !selected.operation ? (
                    <Button
                      colors={colors}
                      icon="Trash2"
                      label="Clean"
                      disabled={!!blocked || !!confirm || !!activeRunForTarget}
                      onPress={() => perform(() => executeAction("clean"))}
                    />
                  ) : null}
                </View>

                {/* Inline Quick Option Toggle Chips */}
                {genericQuickOptions.length > 0 ? (
                  <View style={styles.actions}>
                    {genericQuickOptions.map(([flag]) => (
                      <Chip
                        key={flag}
                        colors={colors}
                        mono
                        label={flag}
                        active={hasFlagToken(options, flag)}
                        disabled={busy}
                        onPress={() => setOptions(toggleFlagToken(options, flag))}
                      />
                    ))}
                  </View>
                ) : null}

                {/* Options + Preset Save */}
                <Field
                  colors={colors}
                  sideLabel
                  mono
                  label="命令选项"
                  placeholder="留空使用项目默认值"
                  value={options}
                  set={setOptions}
                  inputRef={argsInput}
                  error={parsed.error ?? (currentPreview?.field === "options" ? currentPreview.error : undefined)}
                  hint={suggestedOptions && options === suggestedOptions ? "已带入匹配的同步选项，可自由编辑。" : undefined}
                  maxLength={65536}
                  action={allCommonOptions.length > 0 ? <Button colors={colors} label="常用选项" disabled={busy} onPress={() => setPicker(selection)} /> : undefined}
                />
                {suggestedOptions && options !== suggestedOptions ? (
                  <View style={[styles.actions, local.fieldInset]}>
                    <Button colors={colors} small label="带入同步选项" onPress={() => setOptions(suggestedOptions)} />
                  </View>
                ) : null}

                <Field
                  colors={colors}
                  sideLabel
                  label="配置名称"
                  placeholder="如：本地 Release"
                  value={draft.name}
                  set={(value) => changeDraft({ name: value })}
                  error={nameError}
                  action={
                    <Button
                      colors={colors}
                      icon={tight ? undefined : "Save"}
                      label="保存"
                      disabled={!action || !plan || !configuration || !draft.name.trim() || !!nameError}
                      onPress={() => perform(async () => {
                        if (!configuration) return;
                        const name = draft.name.trim();
                        discovery.replaceSaved(await save({ workspaceId, configuration: { ...configuration, name } }));
                        setDraft((old) => ({ ...old, named: name, name }));
                        toast.show(`已保存配置「${name}」`, { variant: "success" });
                      })}
                    />
                  }
                />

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
                        onOpenRun={(id) => { setRunId(id); setDetailTab("output"); }}
                      />
                    ))}
                  </View>
                ) : null}

                {/* Collapsible Extra Artifact Paths */}
                <View style={[local.expander, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
                  <Pressable accessibilityRole="button" accessibilityState={{ expanded: expandedArtifacts }} onPress={() => setExpandedArtifacts((open) => !open)} style={local.expanderHead}>
                    <Icon name={expandedArtifacts ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
                    <Text style={[styles.label, { color: colors.foreground }]}>附加产物路径</Text>
                    <Caption colors={colors}>{artifacts.length ? `可选 · ${artifacts.length} 条` : "可选"}</Caption>
                  </Pressable>
                  {expandedArtifacts ? (
                    <View style={local.expanderBody}>
                      <Field colors={colors} label="每行一个工作区相对路径" placeholder="dist" multiline mono value={draft.artifacts} set={(value) => changeDraft({ artifacts: value })} error={pathError} maxLength={8200} />
                    </View>
                  ) : null}
                </View>

                {/* Collapsible Command Preview */}
                {displayPlan ? (
                  <View style={[local.expander, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
                    <Pressable accessibilityRole="button" accessibilityState={{ expanded: showGenericPreview }} onPress={() => setShowGenericPreview((v) => !v)} style={local.expanderHead}>
                      <Icon name={showGenericPreview ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
                      <Text style={[styles.label, { color: colors.foreground, fontWeight: "600" }]}>命令预览</Text>
                      <Text numberOfLines={1} style={[styles.mono, { flex: 1, color: colors.foregroundMuted, fontSize: 11 }]}>
                        {formatArguments(displayPlan.command.argv)}
                      </Text>
                    </Pressable>
                    {showGenericPreview ? <View style={local.expanderBody}><CommandPreview plan={displayPlan.command} colors={colors} /></View> : null}
                  </View>
                ) : null}

                {draft.named ? (
                  <View style={styles.actions}>
                    <Button
                      colors={colors}
                      small
                      label="删除已保存配置"
                      disabled={!action}
                      onPress={() => perform(async () => {
                        discovery.replaceSaved(await remove({ workspaceId, name: draft.named }));
                        setDraft((old) => ({ ...old, named: "" }));
                      })}
                    />
                  </View>
                ) : null}
              </View>
            ) : (
              <Caption colors={colors}>{discovery.busy ? "正在扫描工作区项目…" : selection ? "原目标已失效，请从左侧重新选择。" : "从目标列表选择要构建的项目或任务。"}</Caption>
            )}
          </Region>
        </View>
      </View>

      {/* Modals */}
      {selected && picker === selection && allCommonOptions.length > 0 ? (
        <OptionPicker
          key={selection}
          colors={colors}
          target={selected}
          context={`${family[selected.adapter]} · ${selected.operation ? "同步" : "构建"}`}
          currentOptions={options}
          close={() => setPicker("")}
          apply={(nextOptions) => {
            setOptions(nextOptions);
            setPicker("");
            requestAnimationFrame(() => argsInput.current?.focus());
          }}
        />
      ) : null}

      <ToolchainModal
        open={toolchainOpen}
        close={() => setToolchainOpen(false)}
        colors={colors}
        tools={tools}
        toolId={tool}
        actual={actual}
        error={currentTools?.error}
        checkError={checkError}
        busy={busy}
        verifying={verifying}
        onRefresh={() => { setCheckError(""); reloadTools((n) => n + 1); }}
        onVerify={checkToolManually}
        onSelect={(id) => {
          if (!selected || id === tool) return;
          setCheckError("");
          perform(async () => {
            await selectTool({ workspaceId, target: selected, tool: id });
            setDraft((old) => ({ ...old, tool: id }));
            setConfirmation(undefined);
          }, setCheckError);
        }}
      />

      {/* Resizable Bottom Run Dock */}
      <ResizeHandle colors={colors} height={dock} min={minDock} max={maxDock} set={setDockHeight} />
      <RunDock
        colors={colors}
        workspaceId={workspaceId}
        height={dock}
        navWidth={navWidth}
        tight={tight}
        runs={runs}
        id={runId}
        tab={detailTab}
        setTab={setDetailTab}
        runsState={runsState}
        reconnectRuns={reconnectRuns}
        busy={!action}
        nowMs={nowMs}
        rememberedArtifacts={rememberedArtifacts}
        onlineDevice={onlineDevice}
        select={(id) => { if (!lock.current) { setRunId(id); setConfirmation(undefined); } }}
        retry={retryRun}
        stop={() => handleStopRun(runId)}
        onInstallArtifact={handleInstallArtifact}
        onRevealArtifact={handleRevealArtifact}
        onPinArtifact={handlePinArtifact}
        onDeleteArtifact={handleDeleteArtifact}
      />
    </View>
  );
}

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden" },
  toolbar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingHorizontal: 12, paddingVertical: 5, minHeight: 46, flexShrink: 0, borderBottomWidth: 1 },
  toolbarTight: { paddingHorizontal: 7, gap: 6 },
  breadcrumb: { flex: 1 },
  stack: { flexShrink: 0 },
  breadcrumbName: { flexShrink: 1, minWidth: 0, fontWeight: "700" },
  toolPill: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderRadius: 6, height: 30, paddingHorizontal: 8, maxWidth: 210 },
  toolPillText: { fontSize: 12, fontWeight: "500", flexShrink: 1 },
  statusDot: { width: 7, height: 7, borderRadius: 4, flexShrink: 0 },
  upper: { flex: 1, minHeight: 0, flexDirection: "row" },
  hidden: { display: "none" },
  search: { padding: 8, gap: 6 },
  navContent: { paddingHorizontal: 6, paddingTop: 2, paddingBottom: 10 },
  group: { gap: 2, marginBottom: 4 },
  groupLabel: { fontSize: 11, fontWeight: "700", paddingHorizontal: 6, paddingTop: 3, paddingBottom: 2 },
  rowBody: { flex: 1, minWidth: 0, gap: 1 },
  rowTitle: { fontWeight: "700", lineHeight: 17 },
  editor: { padding: 12, gap: 10 },
  editorTight: { padding: 8, gap: 8 },
  genericDeck: { gap: 10 },
  actionBar: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, padding: 8, borderRadius: 6, borderWidth: 1 },
  targetHeading: { flexDirection: "row", alignItems: "flex-start", gap: 7 },
  targetName: { fontSize: 15, lineHeight: 20, fontWeight: "700" },
  fieldInset: { marginLeft: 73 },
  expander: { borderRadius: 6, borderWidth: 1 },
  expanderHead: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, minHeight: 32 },
  expanderBody: { paddingHorizontal: 8, paddingBottom: 8 },
});
