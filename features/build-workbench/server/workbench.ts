import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import type { PluginNotifications, PluginNotificationSendInput } from "@getpaseo/plugin/server";
import { adapter, artifact, live, log, NOTIFICATION_KIND, retryable, run, saved, target, targetId, terminal, WORKSPACE_TARGET_LIMIT } from "../shared/contracts";
import type { ActionKind, AndroidModule, Artifact, ArtifactKind, Command, Configuration, Log, Run, Saved, ScopeStatusEntry, ScopeStatusLatest, TargetKey } from "../shared/contracts";
import { changes, observe } from "./artifacts";
import { ArtifactStore, type ArtifactRecordInput } from "./artifact-store";
import { discoverAndroidBuildOutputs, mergeSyncedVariants } from "./android";
import { androidInstallInvocations, detectAndroidSdk, launchAndroidEmulator, listAndroidDevices, stopAndroidApp } from "./android-sdk";
import { finishCmake, prepareCmake } from "./cmake";
import { GradleCache, type GradleScope, type NativeResult } from "./gradle-cache";
import { XcodeCache, type XcodeScope } from "./xcode-cache";
import { gradleProbe, gradleTaskPriority, nativeTarget, parseXcodeProbe } from "./native-projects";
import { digest, inside, missing, readBounded, resolveWithin, workspaceRoot } from "./paths";
import { DirectoryStore } from "./directory-store";
import { ConfigurationFieldError } from "./options";
import { discoverProjects, type ProjectTarget } from "./projects";
import { launch } from "./process";
import type { Invocation, OwnedProcess } from "./process";
import { assertJsConfig, assertPackageBindings, buildArguments, preparation, requirement, toolchains, toolIssues, verifyTool, type Checks } from "./toolchains";
import type { ResolvedTauriCli } from "./tauri-cli";

const HISTORY = 40;
const LOG_CHARS = 256 * 1024;
const LOG_ROWS = 1024;
const XCODE_PROBE_CHARS = 256 * 1024;
const MAX_ACTIVE = 12;
const MAX_RUNNING = 2;
const DEFAULT_BATCH_MS = 35;
const BATCH_ROWS = 32;
const BATCH_CHARS = 16 * 1024;

const runOriginSchema = z.object({
  workspaceId: z.string().min(1).max(256).optional(),
  directory: z.string().min(1).max(2048).optional(),
});

const entrySchema = z.object({
  run,
  rows: z.array(log),
  cursor: z.number(),
  artifacts: z.array(artifact),
  artifactsLimited: z.boolean(),
  origin: runOriginSchema.optional(),
  probeStamp: z.string().optional(),
  probeRoot: z.string().optional(),
  probeContext: z.string().optional(),
  probeTool: z.string().optional(),
  probeFilter: z.string().optional(),
  probeOptions: z.array(z.string()).optional(),
  probeSession: z.string().optional(),
});
const document = z.object({
  sequence: z.number(),
  configurations: z.array(saved),
  tools: z.partialRecord(adapter, z.string()).default({}),
  history: z.array(entrySchema),
});
const checksDocument = z.object({
  version: z.literal(1),
  entries: z.array(z.tuple([z.string(), z.object({ version: z.string().optional(), error: z.string().optional(), pnpmMajor: z.number().optional(), tauriCliMajor: z.number().optional() })])).max(256),
});

type State = z.infer<typeof document>;
type Entry = z.infer<typeof entrySchema>;
export type RunOrigin = z.infer<typeof runOriginSchema>;
export type Workspace = { id: string; root: string; workspaceId?: string; directory?: string; legacyIds?: readonly string[] };
export type WorkbenchOptions = { notifications?: PluginNotifications; batchMs?: number };
export type RunDetailSnapshot = { run: Run; rows: Log[]; cursor: number; truncated: boolean; artifacts: Artifact[]; artifactsLimited: boolean };
export type RunUpdate =
  | { kind: "append"; rows: Log[]; cursor: number; truncated: boolean }
  | { kind: "state"; run: Run; artifacts: Artifact[]; artifactsLimited: boolean };
type RunsSubscriber = { onChange: (runs: Run[]) => void; onClose?: () => void };
type RunSubscriber = { lastCursor: number; onUpdate: (event: RunUpdate) => void; onClose?: () => void };
type StatusSubscriber = { onChange: (scopes: ScopeStatusEntry[]) => void; onClose?: () => void };
type RunChannel = { workspaceId: string; entry: Entry; subscribers: Set<RunSubscriber>; timer?: ReturnType<typeof setTimeout>; pendingRows: number; pendingChars: number };
const runKey = (workspaceId: string, id: string) => JSON.stringify([workspaceId, id]);

function runDisplayTargetName(item: Run): string {
  if (item.configuration.android && item.configuration.tool !== "adb") {
    return `${item.configuration.android.module} (${item.configuration.android.variant})`;
  }
  return item.configuration.target.name;
}

function originFromWorkspace(w: Workspace): RunOrigin | undefined {
  if (w.directory) return { directory: w.directory };
  if (w.workspaceId) return { workspaceId: w.workspaceId };
  return undefined;
}

function formatDuration(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return rem ? `${minutes}m ${rem}s` : `${minutes}m`;
}

function actionVerb(item: Run): string {
  const act = item.action ?? (item.operation === "probe" ? "probe" : "build");
  switch (act) {
    case "sync": return "同步";
    case "probe": return "探测";
    case "run": return "运行";
    case "clean": return "清理";
    default: return "构建";
  }
}

export function buildRunNotification(target: string | Workspace, item: Run, origin?: RunOrigin): PluginNotificationSendInput {
  const verb = actionVerb(item);
  const outcome = item.status === "success" ? "成功" : "失败";
  const project = item.configuration.target.project === "." ? "根目录" : item.configuration.target.project;
  const duration = item.startedAt !== undefined && item.endedAt !== undefined
    ? formatDuration(Math.max(0, item.endedAt - item.startedAt))
    : undefined;
  const androidLabel = item.configuration.android
    ? `${item.configuration.android.module} (${item.configuration.android.variant})`
    : item.configuration.target.name;
  const summary = [`#${item.sequence}`, `${item.configuration.target.adapter} · ${project}`, duration, item.result]
    .filter(Boolean)
    .join(" · ");
  const body = summary.length > 240 ? `${summary.slice(0, 237)}...` : summary;
  // Never fall back to target.id (which is now canonical realpath) as a workspaceId.
  const directory = typeof target === "string" ? undefined : origin?.directory ?? target.directory;
  const workspaceId = typeof target === "string" ? target : directory ? undefined : origin?.workspaceId ?? target.workspaceId;
  return {
    title: `${verb}${outcome}：${androidLabel}`,
    body,
    key: `build-workbench:${item.id}:${item.status}`,
    open: directory
      ? { type: "screen", screenId: "build-workbench-screen", params: { directory, runId: item.id } }
      : workspaceId
        ? { type: "workspace", workspaceId }
        : undefined,
    data: directory
      ? { kind: NOTIFICATION_KIND, directory, runId: item.id }
      : workspaceId
        ? { kind: NOTIFICATION_KIND, workspaceId, runId: item.id }
        : { kind: NOTIFICATION_KIND, runId: item.id },
  };
}

type NativeProbe = {
  adapter: "gradle" | "xcode";
  stamp: string;
  context: string;
  tool: string;
  filter?: string;
  options: string[];
  gradleScope?: GradleScope;
  xcodeScope?: XcodeScope;
};
type AndroidBuildPlan = {
  module: AndroidModule;
  variant: string;
  format: "apk" | "aab" | "aar";
  action: ActionKind;
  deviceSerial?: string;
  adbPath?: string;
  sdkRoot?: string;
  env: NodeJS.ProcessEnv;
};
type Plan = {
  command: Command;
  fingerprint: string;
  operation: Run["operation"];
  action: ActionKind;
  steps: Invocation[];
  outputs: string[];
  hints: string[];
  locks: string[];
  configure?: { base: string; dir: string; stamp: string; tool: string };
  nativeProbe?: NativeProbe;
  androidBuild?: AndroidBuildPlan;
  cargoReport?: { source?: string; dir: string };
  tauriCli?: { context: string; installed?: ResolvedTauriCli };
  checkJsScope?: (phase: "install" | "script") => void;
};
type Job = {
  workspace: Workspace;
  entry: Entry;
  plan: Plan;
  process?: OwnedProcess;
  flush?: ReturnType<typeof setTimeout>;
  stopTimer?: ReturnType<typeof setTimeout>;
  before?: ReturnType<typeof observe>;
  reported?: Set<string>;
  reportLimited?: boolean;
  androidInstalled?: boolean;
};

function cargoMessages(job: Job) {
  const report = job.plan.cargoReport!;
  const root = job.workspace.root;
  const reported = job.reported = new Set<string>();
  let remainder = "";
  let overflow = false;
  return (chunk: string) => {
    let visible = "";
    for (const [i, part] of chunk.split("\n").entries()) {
      if (i > 0) {
        if (!overflow) {
          let value;
          try { value = JSON.parse(remainder); } catch { visible += remainder + "\n"; }
          if (value?.reason === "compiler-message" && typeof value.message?.rendered === "string") visible += value.message.rendered;
          if (value?.reason === "compiler-artifact" && (!report.source || value.manifest_path === report.source)) {
            for (const path of Array.isArray(value.filenames) ? value.filenames : []) {
              if (typeof path !== "string" || !isAbsolute(path) || !inside(report.dir, resolve(path))) continue;
              if (!inside(root, resolve(path)) || reported.size >= 160) { job.reportLimited = true; continue; }
              reported.add(relative(root, resolve(path)));
            }
          }
        }
        remainder = "";
        overflow = false;
      }
      if (remainder.length + part.length <= 256 * 1024 && !overflow) remainder += part;
      else { overflow = true; job.reportLimited = true; }
    }
    return visible;
  };
}

const nativeContext = (tool: string, options: string[]) => digest(JSON.stringify([tool, options]));

export function conflicts(a: { root: string; locks?: string[] }, b: { root: string; locks?: string[] }) {
  const overlaps = (x: string, y: string) => inside(x, y) || inside(y, x);
  return (a.locks ?? [a.root]).some((x) => (b.locks ?? [b.root]).some((y) => overlaps(x, y)));
}

function classifyArtifactKind(path: string, isDir: boolean, isExecutable: boolean): ArtifactKind {
  if (isDir) return path.endsWith(".app") ? "bundle" : "directory";
  const lower = path.toLowerCase();
  if (lower.endsWith(".apk")) return "apk";
  if (lower.endsWith(".aab")) return "aab";
  if (lower.endsWith(".aar")) return "aar";
  if (lower.endsWith(".dmg") || lower.endsWith(".appimage") || lower.endsWith(".deb") || lower.endsWith(".ipa")) return "bundle";
  if (isExecutable || lower.endsWith(".exe") || lower.endsWith(".dylib") || lower.endsWith(".so") || lower.endsWith(".a")) return "binary";
  return "file";
}

export class Workbench {
  readonly #session = randomUUID();
  readonly #checks: Checks = new Map();
  readonly #probes = new Set<OwnedProcess>();
  readonly #jobs: Job[] = [];
  readonly #states = new Map<string, State>();
  readonly #migratedStates = new Set<string>();
  readonly #androidProjectDirs = new Map<string, { root: string; dir: string }>();
  readonly #runsSubscribers = new Map<string, Set<RunsSubscriber>>();
  readonly #runChannels = new Map<string, RunChannel>();
  readonly #statusSubscribers = new Set<StatusSubscriber>();
  readonly #statusByRoot = new Map<string, ScopeStatusEntry>();
  readonly #workspaceAliases = new Map<string, Set<string>>();
  readonly #gradle: GradleCache;
  readonly #xcode: XcodeCache;
  readonly #artifacts: ArtifactStore;
  readonly #directories: DirectoryStore;
  readonly #notifications?: PluginNotifications;
  readonly #batchMs: number;
  #active = true;
  #verificationRoot?: string;
  #closing?: Promise<void>;

  constructor(private readonly data: string, private readonly environment: NodeJS.ProcessEnv = process.env, options?: WorkbenchOptions) {
    this.#gradle = new GradleCache(join(data, "gradle-tasks"));
    this.#xcode = new XcodeCache(join(data, "xcode-schemes"));
    this.#artifacts = new ArtifactStore(join(data, "artifacts"));
    this.#directories = new DirectoryStore(data);
    this.#notifications = options?.notifications;
    this.#batchMs = Math.max(0, options?.batchMs ?? DEFAULT_BATCH_MS);
    this.#loadChecks();
  }

  get directories(): DirectoryStore {
    return this.#directories;
  }

  registerWorkspaceAlias(workspaceId: string, root: string, emit = true) {
    if (!workspaceId || !root) return;
    let aliases = this.#workspaceAliases.get(root);
    if (!aliases) {
      aliases = new Set();
      this.#workspaceAliases.set(root, aliases);
    }
    if (aliases.has(workspaceId)) return;
    aliases.add(workspaceId);
    const existing = this.#statusByRoot.get(root);
    if (existing) {
      this.#statusByRoot.set(root, { ...existing, workspaceIds: [...aliases] });
      if (emit) this.#emitStatus();
    }
  }

  accept = () => { if (!this.#active) throw new Error("构建工作台未启用或已停止"); };

  #checksFile() { return join(this.data, "tool-checks.json"); }
  #loadChecks() {
    try {
      const parsed = checksDocument.parse(JSON.parse(readBounded(this.#checksFile(), 2 * 1024 * 1024)));
      for (const [k, v] of parsed.entries) this.#checks.set(k, v);
    } catch { /* Optional cache file; ignore missing or outdated check cache. */ }
  }
  #persistChecks() {
    try {
      mkdirSync(this.data, { recursive: true, mode: 0o700 });
      const file = this.#checksFile();
      const temp = `${file}.${randomUUID()}.tmp`;
      const entries = [...this.#checks.entries()].slice(-256);
      writeFileSync(temp, JSON.stringify({ version: 1, entries }), { flag: "wx", mode: 0o600 });
      try { renameSync(temp, file); }
      finally { rmSync(temp, { force: true }); }
    } catch { /* Best effort persistence for tool checks. */ }
  }

  #file(id: string) { return join(this.data, digest(id) + ".json"); }
  #readStateFile(file: string): State {
    const raw = readBounded(file, 24 * 1024 * 1024);
    const parsed = document.parse(JSON.parse(raw));
    for (const { run } of parsed.history) {
      if (live(run.status)) Object.assign(run, { status: "interrupted", result: "工作台已重启，之前的进程状态未知", endedAt: Date.now() });
    }
    return parsed;
  }

  #mergeLegacyStates(id: string, state: State, legacyIds?: readonly string[]) {
    if (!legacyIds?.length) return;
    const targetFile = this.#file(id);
    const cleanupFiles: string[] = [];
    let merged = false;

    for (const legacyId of legacyIds) {
      if (!legacyId || legacyId === id) continue;
      const migrationKey = `${id}\0${legacyId}`;
      if (this.#migratedStates.has(migrationKey)) continue;
      const legacyFile = this.#file(legacyId);
      if (legacyFile === targetFile || !existsSync(legacyFile)) {
        this.#migratedStates.add(migrationKey);
        continue;
      }
      let legacy: State;
      try {
        legacy = this.#readStateFile(legacyFile);
      } catch (error) {
        throw new Error("无法读取构建工作台的工作区记录", { cause: error });
      }
      this.#migratedStates.add(migrationKey);

      state.sequence = Math.max(state.sequence, legacy.sequence);
      const seenNames = new Set(state.configurations.map((c) => c.name));
      for (const preset of legacy.configurations) {
        if (!seenNames.has(preset.name) && state.configurations.length < 24) {
          seenNames.add(preset.name);
          state.configurations.push(preset);
        }
      }
      for (const [key, value] of Object.entries(legacy.tools)) {
        const adapterKey = key as keyof State["tools"];
        if (value && !state.tools[adapterKey]) state.tools[adapterKey] = value;
      }
      const seenRuns = new Set(state.history.map((item) => item.run.id));
      for (const entry of legacy.history) {
        if (!seenRuns.has(entry.run.id)) {
          seenRuns.add(entry.run.id);
          state.history.push(entry);
        }
      }
      state.history.sort((a, b) => (b.run.createdAt - a.run.createdAt) || (b.run.sequence - a.run.sequence));
      if (state.history.length > HISTORY) {
        state.history = state.history.slice(0, HISTORY);
      }
      cleanupFiles.push(legacyFile);
      merged = true;
    }

    if (merged) {
      this.#persistState(id, state);
      for (const file of cleanupFiles) {
        try { rmSync(file, { force: true }); } catch { /* Best effort */ }
      }
    }
  }

  #state(w: Workspace) {
    const id = w.id;
    const current = this.#states.get(id);
    if (current) {
      this.#mergeLegacyStates(id, current, w.legacyIds);
      return current;
    }
    let state: State;
    try {
      state = this.#readStateFile(this.#file(id));
    } catch (error) {
      if (!missing(error)) throw new Error("无法读取构建工作台的工作区记录", { cause: error });
      state = { sequence: 0, configurations: [], tools: {}, history: [] };
    }
    this.#mergeLegacyStates(id, state, w.legacyIds);
    if (this.#states.size >= 16) {
      for (const key of this.#states.keys()) {
        if (!this.#jobs.some((job) => job.workspace.id === key)) { this.#states.delete(key); break; }
      }
    }
    this.#states.set(id, state);
    return state;
  }

  #persistState(id: string, state: State) {
    mkdirSync(this.data, { recursive: true, mode: 0o700 });
    const file = this.#file(id);
    const temp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(state), { flag: "wx", mode: 0o600 });
    try { renameSync(temp, file); }
    finally { rmSync(temp, { force: true }); }
  }

  #persist(w: Workspace) {
    this.#persistState(w.id, this.#state(w));
  }

  #checkpoint(job: Job) {
    try { this.#persist(job.workspace); }
    catch { job.entry.run.result = [job.entry.run.result, "无法保存本次运行记录"].filter(Boolean).join("；"); }
  }

  #gradleScope(w: Workspace, t: ProjectTarget): GradleScope {
    const scoped = resolveWithin(w.root, t.cwd);
    const directory = workspaceRoot(scoped);
    if (directory !== scoped) throw new Error("Gradle 项目目录已变化，请刷新");
    const legacyOwners = w.legacyIds?.filter((lid) => lid !== w.id).map((lid) => JSON.stringify([lid, w.root]));
    return { directory, stamp: t.stamp, owner: JSON.stringify([w.id, w.root]), legacyOwners };
  }

  #xcodeScope(w: Workspace, t: ProjectTarget): XcodeScope {
    const legacyOwners = w.legacyIds?.filter((lid) => lid !== w.id).map((lid) => JSON.stringify([lid, w.root]));
    return {
      owner: JSON.stringify([w.id, w.root]),
      project: t.project,
      stamp: t.stamp,
      volatile: t.xcode?.volatile,
      legacyOwners,
    };
  }

  #nativeResults(w: Workspace, t: ProjectTarget): NativeResult[] {
    const validTool = new Set(toolchains(t, this.environment, new Map(), w.root).map((tool) => tool.signature));
    if (t.gradle) {
      const scope = this.#gradleScope(w, t);
      const history = this.#state(w).history;
      return this.#gradle.read(scope, validTool).map((result) => {
        const own = history.find((entry) => entry.run.status === "success" && entry.probeRoot === scope.directory &&
          entry.probeContext === result.context && entry.probeFilter === result.filter);
        return { ...result, options: own?.probeOptions };
      });
    }
    const xcodeScope = this.#xcodeScope(w, t);
    const cached = this.#xcode.read(xcodeScope, validTool, this.#session);
    if (cached.length) return cached;
    // Backward compatibility: surface legacy Xcode probes stored in state history prior to independent XcodeCache.
    const key = targetId({ ...t, name: "list schemes" });
    const scopes = new Set<string>();
    const results: NativeResult[] = [];
    for (const entry of this.#state(w).history) {
      const context = entry.probeContext;
      if (entry.probeStamp !== t.stamp || entry.probeRoot !== w.root || !context || !entry.probeTool || !validTool.has(entry.probeTool) ||
          entry.run.status !== "success" || targetId(entry.run.configuration.target) !== key) continue;
      const scope = JSON.stringify([context, entry.probeFilter]);
      if (scopes.has(scope)) continue;
      scopes.add(scope);
      if (t.xcode?.volatile && entry.probeSession !== this.#session) continue;
      results.push({ context, tool: entry.probeTool, filter: entry.probeFilter, options: entry.probeOptions, names: entry.run.confirmedTargets ?? [], limited: entry.run.confirmedTargetsLimited });
    }
    return results;
  }

  #discovery(w: Workspace) {
    const result = discoverProjects(w.root);
    const ranked: { target: ProjectTarget; priority: number }[] = [];
    let rootSdk: ReturnType<typeof detectAndroidSdk> | undefined;
    let rootSdkChecked = false;
    const getRootSdk = () => {
      if (!rootSdkChecked) {
        rootSdkChecked = true;
        rootSdk = detectAndroidSdk(this.environment, w.root, ".");
      }
      return rootSdk;
    };
    let androidDir: string | undefined;

    for (const t of result.targets) {
      if (t.adapter === "android" && t.android) {
        if (androidDir === undefined) androidDir = t.project;
        const probes = this.#nativeResults(w, t);
        const syncedTasks = probes.flatMap((p) => p.names);
        const latestSync = probes.find((p) => p.syncedAt !== undefined);
        const stale = probes.length > 0 && probes.every((p) => p.stale);
        const projectSdk = t.project === "." ? getRootSdk() : (detectAndroidSdk(this.environment, w.root, t.project) ?? getRootSdk());
        const enriched: ProjectTarget = {
          ...t,
          android: {
            ...t.android,
            modules: mergeSyncedVariants(t.android.modules, syncedTasks, probes.some((p) => p.limited)),
            syncedAt: latestSync?.syncedAt,
            stale,
            sdkRoot: projectSdk?.root,
          },
        };
        ranked.push({ target: enriched, priority: 10 });
        continue;
      }

      if (t.operation && (t.gradle || t.xcode)) {
        const probes = this.#nativeResults(w, t);
        const seen = new Set<string>();
        const latestSync = probes.find((p) => p.syncedAt !== undefined);
        const stale = probes.length > 0 && probes.every((p) => p.stale);
        const probeTarget: ProjectTarget = t.gradle
          ? {
              ...t,
              gradleSync: {
                syncedAt: latestSync?.syncedAt,
                stale,
                taskCount: probes.reduce((acc, p) => acc + p.names.length, 0),
              },
            }
          : t;
        ranked.push({ target: probeTarget, priority: 8 });
        if (stale && t.gradle) {
          result.notices.push(`${t.source}：构建文件已变更，当前沿用上次 Sync 结果，可点击 Sync 更新。`);
        }
        if (probes.some((p) => p.limited)) {
          result.notices.unshift(t.gradle
            ? `${t.source}：探测结果有截断；可用 --workbench-task-filter=:模块: 或任务名片段缩小范围。`
            : `${t.source}：scheme 探测结果有截断。`);
        }
        for (const probe of probes) {
          for (const name of probe.names) {
            if (seen.has(name)) continue;
            seen.add(name);
            const item = nativeTarget(t, name);
            if (item) {
              ranked.push({
                target: {
                  ...item,
                  probeOptions: probe.options,
                  gradleSync: t.gradle ? { syncedAt: probe.syncedAt, stale: probe.stale } : undefined,
                },
                priority: probe === probes[0] && probe.filter ? 7 : item.gradle ? 1 + gradleTaskPriority(name) : 4,
              });
            }
          }
        }
        continue;
      }

      ranked.push({ target: t, priority: t.operation ? 8 : 2 });
    }

    if (ranked.length > WORKSPACE_TARGET_LIMIT) {
      result.notices.unshift(`工作区仅显示 ${WORKSPACE_TARGET_LIMIT} 个目标，优先保留 Android、探测入口和可直接构建的原生目标。`);
      ranked.sort((a, b) => b.priority - a.priority);
    }
    result.targets = ranked.slice(0, WORKSPACE_TARGET_LIMIT).map((item) => item.target);
    result.notices = [...new Set(result.notices)].slice(0, 32);
    this.#androidProjectDirs.set(w.id, { root: w.root, dir: androidDir ?? "." });
    return result;
  }

  #lookup(w: Workspace, key: TargetKey): ProjectTarget {
    const result = this.#discovery(w).targets.find((item) => targetId(item) === targetId(key));
    if (!result) throw new Error("目标已删除、移动或不可用，请刷新后重新选择");
    return result;
  }

  discover(w: Workspace) {
    const { targets, notices } = this.#discovery(w);
    return {
      targets: targets.map((t) => target.parse({ ...t, confirmed: t.confirmed ?? !!t.cmake?.tool })),
      notices,
      configurations: this.#state(w).configurations,
    };
  }

  #cache(w: Workspace, t: TargetKey) {
    const prefix = JSON.stringify([w.id, w.root, t.adapter, t.project]) + ":";
    const result = new Map<string, Checks extends Map<string, infer V> ? V : never>();
    for (const [key, value] of this.#checks) {
      if (key.startsWith(prefix)) result.set(key.slice(prefix.length), value);
    }
    if (w.legacyIds?.length) {
      let migrated = false;
      for (const legacyId of w.legacyIds) {
        if (!legacyId || legacyId === w.id) continue;
        const legacyPrefix = JSON.stringify([legacyId, w.root, t.adapter, t.project]) + ":";
        for (const [key, value] of [...this.#checks]) {
          if (!key.startsWith(legacyPrefix)) continue;
          const sig = key.slice(legacyPrefix.length);
          if (!result.has(sig)) {
            result.set(sig, value);
            this.#checks.set(prefix + sig, value);
            migrated = true;
          }
        }
      }
      if (migrated) this.#persistChecks();
    }
    return result;
  }

  tools(w: Workspace, k: TargetKey) {
    const t = this.#lookup(w, k);
    const results = t.gradle && !t.operation && t.adapter === "gradle" ? this.#nativeResults(w, t) : [];
    const candidates = toolchains(t, this.environment, this.#cache(w, t), w.root).map(({ candidate, signature }) => {
      const match = results.find((p) => p.tool === signature && p.names.includes(t.name) && p.options &&
        p.context === nativeContext(signature, p.options));
      return match ? { ...candidate, probeOptions: match.options } : candidate;
    });
    const state = this.#state(w);
    const mirrored = t.adapter === "android" && state.tools.gradle && candidates.some((c) => c.id === state.tools.gradle)
      ? state.tools.gradle
      : undefined;
    const savedTool = state.tools[t.adapter] ?? mirrored;
    const hasAndroidSdk = candidates.some((c) => !!c.androidSdk);
    return {
      candidates,
      requirement: requirement(t),
      issues: toolIssues(t, this.environment, w.root, { hasCandidates: candidates.length > 0, hasAndroidSdk }),
      selected: savedTool,
    };
  }

  selectTool(w: Workspace, key: TargetKey, id: string) {
    const t = this.#lookup(w, key);
    const candidates = toolchains(t, this.environment, this.#cache(w, t), w.root).map(({ candidate }) => candidate);
    if (!candidates.some((tool) => tool.id === id)) throw new Error("所选工具不在工作区候选列表中");
    const state = this.#state(w);
    state.tools[key.adapter] = id;
    if (t.gradle?.androidProject && (key.adapter === "android" || key.adapter === "gradle")) {
      state.tools.android = id;
      state.tools.gradle = id;
    }
    this.#persist(w);
    return { selected: id };
  }

  async verify(w: Workspace, c: Configuration) {
    this.accept();
    if (this.#verificationRoot) throw new Error("已有工具检查在进行，请稍后重试");
    if (this.#jobs.some((job) => conflicts({ root: w.root }, { root: job.workspace.root, locks: job.plan.locks }))) {
      throw new Error("此工作区有排队或运行的任务，请在任务结束后检查工具");
    }
    const t = this.#lookup(w, c.target);
    const tool = toolchains(t, this.environment, this.#cache(w, t), w.root).find(({ candidate }) => candidate.id === c.tool);
    if (!tool) throw new Error(toolIssues(t, this.environment, w.root).join("；") || "工具不存在或路径已变更，请刷新后重新选择");
    this.#verificationRoot = w.root;
    const cacheKey = JSON.stringify([w.id, w.root, t.adapter, t.project]) + ":" + tool.signature;
    try {
      const found = await verifyTool(t, tool, this.#probes, this.accept, w.root);
      const updated = this.#lookup(w, c.target);
      const refreshed = toolchains(updated, this.environment, new Map(), w.root).find(({ candidate }) => candidate.id === c.tool);
      if (refreshed?.signature !== tool.signature || updated.stamp !== t.stamp) throw new Error("检查期间工具或项目声明发生变化，请重试");
      if (this.#checks.size >= 256) { const oldest = this.#checks.keys().next(); if (!oldest.done) this.#checks.delete(oldest.value); }
      this.#checks.set(cacheKey, found);
      this.#persistChecks();
      return { ...tool.candidate, version: found.version, checkError: undefined };
    } catch (error) {
      if (this.#active && error instanceof Error && !/检查期间工具或项目声明发生变化|未启用或已停止/u.test(error.message)) {
        if (this.#checks.size >= 256) { const oldest = this.#checks.keys().next(); if (!oldest.done) this.#checks.delete(oldest.value); }
        this.#checks.set(cacheKey, { error: error.message });
        this.#persistChecks();
      }
      throw error;
    } finally { this.#verificationRoot = undefined; this.#pump(); }
  }

  #plan(w: Workspace, c: Configuration): Plan {
    this.accept();
    if (w.root !== workspaceRoot(w.root)) throw new Error("工作区目录已变化，请刷新");
    const t = this.#lookup(w, c.target);
    if (t.blocked) throw new Error(t.blocked);
    const tool = toolchains(t, this.environment, this.#cache(w, t), w.root).find(({ candidate }) => candidate.id === c.tool);
    if (!tool) throw new Error("所选工具不存在或路径已变更，请重新选择");
    if (tool.candidate.gradleRuntime?.status === "incompatible") throw new Error(tool.candidate.gradleRuntime.reason);

    const action: ActionKind = c.action ?? (t.operation === "probe" ? "probe" : "build");
    const build = buildArguments(w.root, t, c.options, tool, action, c.android);
    const args = build.args;
    const hints = t.adapter === "npm" || t.adapter === "pnpm" || t.tauri ? build.outputs.filter((path) => !c.artifacts.includes(path)) : [];
    const outputs = [...new Set([...build.outputs, ...c.artifacts])];
    for (const dir of c.artifacts) {
      const xcodeOutput = t.xcode && (dir === t.xcode.derived || dir.startsWith(t.xcode.derived + "/")) && !dir.split("/").slice(1).some((part) => part.startsWith("."));
      try {
        if (!xcodeOutput && (dir === "." || dir.split("/").some((part) => part.startsWith(".")))) throw new Error("产物须指定明确的工作区相对路径（隐藏目录仅支持本次 Xcode 的 DerivedData）");
        resolveWithin(w.root, dir);
      } catch (error) { throw new ConfigurationFieldError("artifacts", error); }
    }
    const cwd = resolveWithin(w.root, t.cwd);
    const prep = action === "clean" ? { steps: [] } : preparation(w.root, t, tool);
    const notes = [...(tool.overrides ?? [])];
    for (const [name, path] of Object.entries(build.environment ?? {})) notes.push(`${name}=${path}`);
    for (const [name, path] of Object.entries(tool.bindings ?? {})) notes.push(`${name} → ${path}`);
    if (prep.notice) notes.push(prep.notice);
    if (build.tauriCli) {
      const { request, installed } = build.tauriCli;
      notes.push(`Tauri CLI 由 ${request.owner === "." ? "安装根目录" : request.owner} 声明；${installed ? `已找到 ${installed.version}，准备依赖后再次核对` : "准备依赖后确认入口，不使用宿主或其他包的 CLI"}。`);
      notes.push(`Tauri 钩子按 ${request.manager} 的顺序搜索前端项目工具；Node、包管理器和 Rust 仍使用选定的工具。`);
    }
    if (build.androidRun) {
      const { module: mod, variant, format, deviceSerial } = build.androidRun;
      if (action === "run" && deviceSerial) {
        notes.push(`构建 ${mod.path} (${variant}) 成功后，将自动通过 adb 安装 APK 到 ${deviceSerial}${mod.applicationId ? ` 并启动 ${mod.applicationId}` : ""}。`);
      } else if (action === "build") {
        notes.push(`将自动识别并归档 ${mod.path} (${variant}) 的 ${format.toUpperCase()} 产物到产物库，后续可直接复用安装。`);
      }
    }
    if (hints.length) notes.push(`产物线索（未经构建工具确认）：${hints.join("、")}`);
    if (!outputs.length && !build.cargoReport && !t.operation && !build.androidRun && action !== "clean" && action !== "sync") {
      notes.push("未取得原生产物路径；可手填要观察的工作区路径。");
    }

    const context = nativeContext(tool.signature, build.nativeOptions ?? []);
    if (t.adapter === "gradle" && !t.operation && action === "build") {
      const results = this.#nativeResults(w, t);
      const exactMatch = results.find((p) => p.context === context && p.names.includes(t.name));
      if (!exactMatch) throw new Error("当前工具或配置选项下未确认此目标；请先执行 Sync（探测）");
    }
    if (t.xcode && !t.operation && action === "build") {
      const probe = this.#nativeResults(w, t).find((p) => p.context === context && p.names.includes(t.name));
      if (!probe) throw new Error("当前工具或配置选项下未确认此目标；请先用同一工具和项目配置探测");
    }
    if (build.taskFilter) notes.push(`仅收录匹配 ${build.taskFilter} 的任务`);

    const executable = build.executable ?? tool.executable;
    const command: Command = {
      cwd: t.cwd,
      source: t.source,
      argv: [executable, ...args],
      tool: tool.candidate,
      ...(prep.steps.length ? { preparation: prep.steps.map(({ cwd, invocation }) => ({ cwd, argv: [invocation.executable, ...invocation.args] })) } : {}),
      ...(notes.length ? { notes } : {}),
    };
    const locks = [...new Set([w.root, build.cargo?.targetDir, build.cargo?.buildDir, ...(build.sharedWrites ?? [])].filter((p): p is string => !!p))];
    const tauriCli = build.tauriCli && {
      installed: build.tauriCli.installed,
      context: digest(JSON.stringify([t.tauri?.declaration, build.tauriCli.request, tool.signature, cwd, executable, args.slice(1),
        outputs, locks, build.cargo, build.environment, build.scriptBins, build.planInputs, command.preparation])),
    };
    const fingerprint = digest(JSON.stringify([w.root, targetId(t), action, c.android, t.stamp, tool.signature, command, outputs, locks, build.cargo, build.planInputs, tauriCli]));
    const configure = build.configureDir && t.cmake ? { base: t.cmake.dir, dir: build.configureDir, stamp: t.cmake.stamp, tool: tool.signature } : undefined;
    const isNativeSync = (action === "probe" || action === "sync") && (t.adapter === "gradle" || t.adapter === "android" || t.adapter === "xcode");
    const nativeProbe: NativeProbe | undefined = isNativeSync
      ? {
          adapter: t.adapter === "xcode" ? "xcode" : "gradle",
          stamp: t.stamp,
          context,
          tool: tool.signature,
          filter: build.taskFilter,
          options: build.nativeOptions ?? [],
          gradleScope: (t.adapter === "gradle" || t.adapter === "android") ? this.#gradleScope(w, t) : undefined,
          xcodeScope: t.adapter === "xcode" ? this.#xcodeScope(w, t) : undefined,
        }
      : undefined;
    const androidBuild: AndroidBuildPlan | undefined = build.androidRun
      ? {
          ...build.androidRun,
          adbPath: tool.candidate.androidSdk?.adbPath,
          sdkRoot: tool.candidate.androidSdk?.root,
          env: tool.env,
        }
      : undefined;
    const main: Invocation = {
      executable,
      args,
      cwd,
      env: { ...tool.env, ...build.environment },
      bindings: tool.bindings,
      scriptBins: build.scriptBins,
      reapAfterExit: !!(t.gradle || t.adapter === "android"),
      bindingDirectory: t.cmake ? join(this.data, "cmake-bin", digest(JSON.stringify(tool.bindings ?? {}))) : undefined,
    };
    const cargoReport = build.cargoReport && build.cargo ? { source: t.cargo?.name ? resolveWithin(w.root, t.source) : undefined, dir: build.cargo.targetDir } : undefined;
    const checkJsScope: Plan["checkJsScope"] = t.adapter === "npm" || t.adapter === "pnpm" || t.tauri?.manager
      ? (phase) => assertJsConfig(w.root, t, tool, phase)
      : undefined;
    const operation: Run["operation"] = action === "probe" || action === "sync" ? "probe" : undefined;
    return { command, fingerprint, operation, action, steps: [...prep.steps.map(({ invocation }) => invocation), main], outputs, hints, configure, nativeProbe, androidBuild, cargoReport, locks, tauriCli, checkJsScope };
  }

  preview(w: Workspace, c: Configuration) {
    const { command, fingerprint } = this.#plan(w, c);
    return { command, fingerprint };
  }

  save(w: Workspace, c: Saved) {
    this.#plan(w, c);
    const state = this.#state(w);
    const configurations = [c, ...state.configurations.filter((old) => old.name !== c.name)];
    if (configurations.length > 24) throw new Error("配置达到上限，请先删除不再使用的配置");
    state.configurations = configurations;
    this.#persist(w);
    return configurations;
  }

  remove(w: Workspace, name: string) {
    const state = this.#state(w);
    state.configurations = state.configurations.filter((c) => c.name !== name);
    this.#persist(w);
    return state.configurations;
  }

  // --- Android devices & emulators ---
  #androidProjectDir(w: Workspace) {
    const cached = this.#androidProjectDirs.get(w.id);
    if (cached && cached.root === w.root) return cached.dir;
    const androidTarget = this.#discovery(w).targets.find((t) => t.adapter === "android");
    return androidTarget?.project ?? ".";
  }

  androidDevices(w: Workspace) {
    this.accept();
    return listAndroidDevices(this.environment, w.root, this.#androidProjectDir(w));
  }

  androidLaunchEmulator(w: Workspace, avd: string) {
    this.accept();
    return launchAndroidEmulator(avd, this.environment, w.root, this.#androidProjectDir(w));
  }

  androidStopApp(w: Workspace, deviceSerial: string, applicationId: string) {
    this.accept();
    return stopAndroidApp(deviceSerial, applicationId, this.environment, w.root, this.#androidProjectDir(w));
  }

  // --- Persistent artifact library ---
  artifactsList(w: Workspace) {
    this.accept();
    return this.#artifacts.list(w.id, w.root, w.legacyIds);
  }

  artifactUpdate(w: Workspace, id: string, patch: { pinned?: boolean; note?: string }) {
    this.accept();
    return this.#artifacts.update(w.id, w.root, id, patch, w.legacyIds);
  }

  artifactDelete(w: Workspace, id: string) {
    this.accept();
    return this.#artifacts.remove(w.id, w.root, id, w.legacyIds);
  }

  artifactReveal(w: Workspace, id: string) {
    this.accept();
    return this.#artifacts.reveal(w.id, w.root, id, w.legacyIds);
  }

  artifactInstall(w: Workspace, artifactId: string, deviceSerial: string, launchApp = true) {
    this.accept();
    if (this.#jobs.length >= MAX_ACTIVE) throw new Error("排队与运行任务已达到宿主上限");
    if (process.platform === "win32") throw new Error("当前仅支持可管理 POSIX 进程组的宿主");
    const { item, absolutePath } = this.#artifacts.resolveItem(w.id, w.root, artifactId, w.legacyIds);
    if (item.kind !== "apk") throw new Error("仅 APK 产物支持直接安装到 Android 设备");
    const sdk = detectAndroidSdk(this.environment, w.root, item.project);
    if (!sdk?.adbPath) throw new Error("未检测到 adb 可执行文件，无法安装 APK");

    const steps = androidInstallInvocations({
      adbPath: sdk.adbPath,
      sdkRoot: sdk.root,
      cwd: w.root,
      deviceSerial,
      apkPath: absolutePath,
      applicationId: item.applicationId,
      launcherActivity: item.launcherActivity,
      launchApp,
      env: this.environment,
    });
    const command: Command = {
      cwd: item.project,
      source: item.sourcePath,
      argv: [steps[0]!.executable, ...steps[0]!.args],
      tool: {
        id: "adb",
        label: `ADB · ${sdk.adbPath}`,
        paths: [sdk.adbPath],
        requirement: "Android SDK platform-tools",
        version: sdk.platforms[0] ?? "Android SDK",
      },
      notes: [
        `复用已记忆的产物 #${item.runSequence} · ${item.name}`,
        launchApp && item.applicationId ? `安装后自动启动 ${item.applicationId}` : "仅安装，不自动启动",
      ],
    };
    const configuration: Configuration = {
      target: { adapter: "android", project: item.project, name: `${launchApp ? "安装并运行" : "安装"} ${item.name}` },
      tool: "adb",
      options: [],
      artifacts: [],
      action: "run",
      android: item.module && item.variant
        ? { module: item.module, variant: item.variant, format: "apk", deviceSerial }
        : undefined,
    };
    const fingerprint = digest(JSON.stringify([w.root, artifactId, deviceSerial, launchApp, absolutePath]));
    const plan: Plan = {
      command,
      fingerprint,
      operation: undefined,
      action: "run",
      steps,
      outputs: [],
      hints: [],
      locks: [join(this.data, "adb-lock", deviceSerial)],
    };

    const state = this.#state(w);
    const origin = originFromWorkspace(w);
    const entry: Entry = {
      run: {
        id: randomUUID(),
        sequence: ++state.sequence,
        status: "queued",
        configuration,
        command,
        fingerprint,
        action: "run",
        rememberedArtifactIds: [item.id],
        createdAt: Date.now(),
      },
      rows: [],
      cursor: 0,
      artifacts: [{ path: item.sourcePath, state: "existing", origin: "native" }],
      artifactsLimited: false,
      origin,
    };
    const old = state.history;
    state.history = [entry, ...old];
    while (state.history.length > HISTORY) {
      const index = state.history.findLastIndex(({ run }) => !live(run.status) && !this.#jobs.some((job) => job.entry.run.id === run.id));
      if (index < 0) break;
      state.history.splice(index, 1);
    }
    try { this.#persist(w); }
    catch (e) { state.history = old; throw e; }

    this.#jobs.push({ workspace: w, plan, entry, androidInstalled: true });
    this.#pump();
    if (entry.run.status === "queued") {
      this.#emitRuns(w.id);
      this.#refreshScopeStatus(w, entry.run, entry.origin);
    }
    return { kind: "started" as const, run: { ...entry.run } };
  }

  list(w: Workspace) { return this.#state(w).history.map((item) => ({ ...item.run })); }
  #entry(w: Workspace, id: string) {
    const entry = this.#state(w).history.find((item) => item.run.id === id);
    if (!entry) throw new Error("当前工作区没有这次运行记录");
    return entry;
  }
  detail(w: Workspace, id: string, cursor: number) {
    const entry = this.#entry(w, id);
    const rows = entry.rows.filter((row) => row.cursor > cursor).slice(0, 64);
    return {
      ...entry,
      run: { ...entry.run },
      rows,
      cursor: rows.at(-1)?.cursor ?? entry.cursor,
      truncated: cursor < (entry.rows[0]?.cursor ?? entry.cursor + 1) - 1,
    };
  }

  subscribeRuns(w: Workspace, onChange: (runs: Run[]) => void, onClose?: () => void) {
    this.accept();
    const initial = this.list(w);
    const subscriber: RunsSubscriber = { onChange, onClose };
    let set = this.#runsSubscribers.get(w.id);
    if (!set) {
      set = new Set();
      this.#runsSubscribers.set(w.id, set);
    }
    set.add(subscriber);
    let active = true;
    const unsubscribe = () => {
      if (!active) return;
      active = false;
      const current = this.#runsSubscribers.get(w.id);
      if (!current) return;
      current.delete(subscriber);
      if (current.size === 0) this.#runsSubscribers.delete(w.id);
    };
    return { initial, unsubscribe };
  }

  subscribeRun(w: Workspace, id: string, onUpdate: (event: RunUpdate) => void, onClose?: () => void) {
    this.accept();
    const entry = this.#entry(w, id);
    const initial: RunDetailSnapshot = {
      run: { ...entry.run },
      rows: entry.rows.map((row) => ({ ...row })),
      cursor: entry.cursor,
      truncated: 0 < (entry.rows[0]?.cursor ?? entry.cursor + 1) - 1,
      artifacts: entry.artifacts.map((item) => ({ ...item })),
      artifactsLimited: entry.artifactsLimited,
    };
    if (terminal(entry.run)) {
      return { initial, terminal: true, unsubscribe: () => {} };
    }
    const key = runKey(w.id, id);
    let channel = this.#runChannels.get(key);
    if (!channel) {
      channel = { workspaceId: w.id, entry, subscribers: new Set(), pendingRows: 0, pendingChars: 0 };
      this.#runChannels.set(key, channel);
    }
    const subscriber: RunSubscriber = { lastCursor: entry.cursor, onUpdate, onClose };
    channel.subscribers.add(subscriber);
    let active = true;
    const unsubscribe = () => {
      if (!active) return;
      active = false;
      const current = this.#runChannels.get(key);
      if (!current) return;
      current.subscribers.delete(subscriber);
      if (current.subscribers.size === 0) {
        if (current.timer) clearTimeout(current.timer);
        this.#runChannels.delete(key);
      }
    };
    return { initial, terminal: false, unsubscribe };
  }

  subscriberCounts() {
    let runs = 0;
    for (const set of this.#runsSubscribers.values()) runs += set.size;
    let runCount = 0;
    for (const channel of this.#runChannels.values()) runCount += channel.subscribers.size;
    return { runs, run: runCount, status: this.#statusSubscribers.size };
  }

  statusSnapshot(): ScopeStatusEntry[] {
    const out: ScopeStatusEntry[] = [];
    for (const [root, entry] of this.#statusByRoot) {
      const aliases = this.#workspaceAliases.get(root);
      out.push({
        ...entry,
        workspaceIds: aliases ? [...aliases] : [...entry.workspaceIds],
        latest: entry.latest ? { ...entry.latest } : undefined,
      });
    }
    return out;
  }

  subscribeStatus(onChange: (scopes: ScopeStatusEntry[]) => void, onClose?: () => void) {
    this.accept();
    const initial = this.statusSnapshot();
    const subscriber: StatusSubscriber = { onChange, onClose };
    this.#statusSubscribers.add(subscriber);
    let active = true;
    const unsubscribe = () => {
      if (!active) return;
      active = false;
      this.#statusSubscribers.delete(subscriber);
    };
    return { initial, unsubscribe };
  }

  #emitStatus() {
    if (!this.#statusSubscribers.size) return;
    const snapshot = this.statusSnapshot();
    for (const sub of [...this.#statusSubscribers]) {
      try {
        sub.onChange(snapshot.map((entry) => ({
          ...entry,
          workspaceIds: [...entry.workspaceIds],
          latest: entry.latest ? { ...entry.latest } : undefined,
        })));
      } catch { /* Isolate subscriber callback errors from workbench state. */ }
    }
  }

  #refreshScopeStatus(w: Workspace, latestRun?: Run, latestOrigin?: RunOrigin) {
    if (w.workspaceId) this.registerWorkspaceAlias(w.workspaceId, w.root, false);
    let runningCount = 0;
    let queuedCount = 0;
    let stoppingCount = 0;
    for (const job of this.#jobs) {
      if (job.workspace.root !== w.root) continue;
      if (job.entry.run.status === "stopping") stoppingCount++;
      else if (job.entry.run.status === "running") runningCount++;
      else if (job.entry.run.status === "queued") queuedCount++;
    }
    const prev = this.#statusByRoot.get(w.root);
    let latest: ScopeStatusLatest | undefined = prev?.latest;
    if (latestRun) {
      latest = {
        id: latestRun.id,
        sequence: latestRun.sequence,
        status: latestRun.status,
        action: latestRun.action,
        operation: latestRun.operation,
        targetName: runDisplayTargetName(latestRun),
        createdAt: latestRun.createdAt,
        startedAt: latestRun.startedAt,
        endedAt: latestRun.endedAt,
        workspaceId: latestOrigin?.workspaceId ?? w.workspaceId,
        directory: latestOrigin?.directory ?? w.directory,
      };
    }
    const aliases = this.#workspaceAliases.get(w.root);
    this.#statusByRoot.set(w.root, {
      root: w.root,
      workspaceIds: aliases ? [...aliases] : w.workspaceId ? [w.workspaceId] : [],
      runningCount,
      queuedCount,
      stoppingCount,
      latest,
    });
    this.#emitStatus();
  }

  #emitRuns(workspaceId: string) {
    const subscribers = this.#runsSubscribers.get(workspaceId);
    if (!subscribers?.size) return;
    const state = this.#states.get(workspaceId);
    if (!state) return;
    const snapshot = state.history.map((item) => ({ ...item.run }));
    for (const sub of [...subscribers]) {
      try { sub.onChange(snapshot.map((item) => ({ ...item }))); }
      catch { /* Isolate subscriber callback errors from workbench state. */ }
    }
  }

  #scheduleLogFlush(workspaceId: string, entry: Entry, addedRows: number, addedChars: number) {
    const channel = this.#runChannels.get(runKey(workspaceId, entry.run.id));
    if (!channel || !channel.subscribers.size) return;
    channel.pendingRows += addedRows;
    channel.pendingChars += addedChars;
    if (this.#batchMs === 0 || channel.pendingRows >= BATCH_ROWS || channel.pendingChars >= BATCH_CHARS) {
      this.#flushRunLogs(channel);
      return;
    }
    if (!channel.timer) {
      channel.timer = setTimeout(() => {
        channel.timer = undefined;
        this.#flushRunLogs(channel);
      }, this.#batchMs);
      channel.timer.unref();
    }
  }

  #flushRunLogs(channel: RunChannel) {
    if (channel.timer) { clearTimeout(channel.timer); channel.timer = undefined; }
    channel.pendingRows = 0;
    channel.pendingChars = 0;
    const { entry } = channel;
    const firstCursor = entry.rows[0]?.cursor ?? entry.cursor + 1;
    for (const sub of [...channel.subscribers]) {
      const truncated = sub.lastCursor < firstCursor - 1;
      const rows = entry.rows.filter((row) => row.cursor > sub.lastCursor).map((row) => ({ ...row }));
      if (!rows.length && !truncated) continue;
      sub.lastCursor = entry.cursor;
      try { sub.onUpdate({ kind: "append", rows, cursor: entry.cursor, truncated }); }
      catch { /* Isolate subscriber callback errors from build execution. */ }
    }
  }

  #emitRunState(workspaceId: string, entry: Entry, finished = false) {
    const key = runKey(workspaceId, entry.run.id);
    const channel = this.#runChannels.get(key);
    if (!channel || !channel.subscribers.size) return;
    this.#flushRunLogs(channel);
    const subscribers = [...channel.subscribers];
    if (finished) {
      if (channel.timer) clearTimeout(channel.timer);
      channel.subscribers.clear();
      this.#runChannels.delete(key);
    }
    for (const sub of subscribers) {
      try {
        sub.onUpdate({
          kind: "state",
          run: { ...entry.run },
          artifacts: entry.artifacts.map((item) => ({ ...item })),
          artifactsLimited: entry.artifactsLimited,
        });
      } catch { /* Isolate subscriber callback errors. */ }
    }
  }

  #closeSubscribers() {
    const callbacks: Array<() => void> = [];
    for (const set of this.#runsSubscribers.values()) {
      for (const sub of set) if (sub.onClose) callbacks.push(sub.onClose);
    }
    this.#runsSubscribers.clear();
    for (const channel of this.#runChannels.values()) {
      if (channel.timer) clearTimeout(channel.timer);
      for (const sub of channel.subscribers) if (sub.onClose) callbacks.push(sub.onClose);
      channel.subscribers.clear();
    }
    this.#runChannels.clear();
    for (const sub of this.#statusSubscribers) {
      if (sub.onClose) callbacks.push(sub.onClose);
    }
    this.#statusSubscribers.clear();
    for (const callback of callbacks) {
      try { callback(); } catch { /* Ignore teardown callback errors. */ }
    }
  }

  #notifyFinished(workspace: Workspace, item: Run, origin?: RunOrigin) {
    if (!this.#active || !this.#notifications) return;
    if (item.status !== "success" && item.status !== "failed") return;
    const payload = buildRunNotification(workspace, item, origin);
    try {
      void Promise.resolve(this.#notifications.send(payload)).catch(() => {
        // Notification failures must never affect build task state.
      });
    } catch {
      // Ignore synchronous errors from host notification transport.
    }
  }

  start(w: Workspace, configuration: Configuration, expected: string) {
    return this.#submit(w, configuration, expected);
  }

  #submit(w: Workspace, configuration: Configuration, expected: string, previewOnly = false) {
    const plan = this.#plan(w, configuration);
    if (previewOnly || plan.fingerprint !== expected) return { kind: "changed" as const, command: plan.command, fingerprint: plan.fingerprint };
    if (!plan.command.tool.version) throw new Error("请先检查所选工具的实际版本");
    if (this.#jobs.length >= MAX_ACTIVE) throw new Error("排队与运行任务已达到宿主上限");
    if (process.platform === "win32") throw new Error("当前仅支持可管理 POSIX 进程组的宿主");
    const state = this.#state(w);
    const origin = originFromWorkspace(w);
    const entry: Entry = {
      run: {
        id: randomUUID(),
        sequence: ++state.sequence,
        status: "queued",
        configuration,
        command: plan.command,
        fingerprint: plan.fingerprint,
        operation: plan.operation,
        action: plan.action,
        createdAt: Date.now(),
      },
      rows: [],
      cursor: 0,
      artifacts: [],
      artifactsLimited: false,
      origin,
    };
    const old = state.history;
    state.history = [entry, ...old];
    while (state.history.length > HISTORY) {
      const index = state.history.findLastIndex(({ run }) => !live(run.status) && !this.#jobs.some((job) => job.entry.run.id === run.id));
      if (index < 0) break;
      state.history.splice(index, 1);
    }
    try { this.#persist(w); }
    catch (e) { state.history = old; throw e; }
    this.#jobs.push({ workspace: w, plan, entry });
    this.#pump();
    if (entry.run.status === "queued") {
      this.#emitRuns(w.id);
      this.#refreshScopeStatus(w, entry.run, entry.origin);
    }
    return { kind: "started" as const, run: { ...entry.run } };
  }

  retry(w: Workspace, id: string, fingerprint?: string, previewOnly = false) {
    const { run } = this.#entry(w, id);
    if (!retryable(run.status)) throw new Error("只能重试失败、已停止或中断的任务");
    if (this.#jobs.some((job) => job.entry.run.id === id)) throw new Error("仍未确认原进程退出，暂时不能重试");
    if (run.configuration.tool === "adb") {
      const artifactId = run.rememberedArtifactIds?.[0];
      const deviceSerial = run.configuration.android?.deviceSerial;
      if (!artifactId || !deviceSerial) throw new Error("原安装记录缺少产物或设备信息，请从产物库重新安装");
      return this.artifactInstall(w, artifactId, deviceSerial, true);
    }
    return this.#submit(w, run.configuration, fingerprint ?? run.fingerprint, previewOnly);
  }

  #pump() {
    if (!this.#active) return;
    const running = this.#jobs.filter((job) => job.process);
    const scope = (job: Job) => ({ root: job.workspace.root, locks: job.plan.locks });
    const queues: Job[] = [];
    for (const job of [...this.#jobs]) {
      if (running.length >= MAX_RUNNING) break;
      if (job.process) continue;
      if ((this.#verificationRoot && conflicts(scope(job), { root: this.#verificationRoot })) ||
          [...running, ...queues].some((other) => conflicts(scope(job), scope(other)))) { queues.push(job); continue; }
      try {
        let steps = job.plan.steps;
        if (!job.androidInstalled) {
          const current = this.#plan(job.workspace, job.entry.run.configuration);
          if (job.plan.fingerprint !== current.fingerprint) throw new Error("排队期间声明或工具发生变化，请检查并重试");
          steps = current.steps;
          if (job.plan.configure) prepareCmake(job.workspace.root, job.plan.configure.base, job.plan.configure.dir);
          job.before = observe(job.workspace.root, job.plan.outputs);
        }
        Object.assign(job.entry.run, { status: "running", startedAt: Date.now() });
        this.#checkpoint(job);
        this.#emitRunState(job.workspace.id, job.entry);
        this.#emitRuns(job.workspace.id);
        this.#refreshScopeStatus(job.workspace, job.entry.run, job.entry.origin);
        this.#step(job, steps, 0);
        running.push(job);
      } catch (e) { this.#finish(job, "failed", (e as Error).message); }
    }
  }

  #step(job: Job, steps: Invocation[], index: number, postSteps?: Invocation[]) {
    let invocation = steps[index]!;
    const preparing = !postSteps && index < steps.length - 1 && !job.androidInstalled;
    const approvedCli = job.plan.tauriCli;
    if (!preparing && !postSteps && approvedCli) {
      const refreshed = this.#plan(job.workspace, job.entry.run.configuration);
      if (refreshed.tauriCli?.context !== approvedCli.context) throw new Error("准备依赖期间 Tauri 项目或工具配置发生变化，请重新预览");
      const installed = refreshed.tauriCli.installed;
      if (!installed) throw new Error("依赖准备后仍无法核对所声明的 Tauri CLI；检查安装结果后重试，不改用其他 CLI");
      if (approvedCli.installed && (approvedCli.installed.path !== installed.path || approvedCli.installed.stamp !== installed.stamp)) {
        throw new Error("依赖准备后 Tauri CLI 与预览不同，请重新预览并确认");
      }
      invocation = refreshed.steps.at(-1)!;
      job.entry.run.command = { ...refreshed.command, preparation: job.plan.command.preparation };
      this.#checkpoint(job);
      this.#emitRunState(job.workspace.id, job.entry);
      this.#emitRuns(job.workspace.id);
    }
    const phase = postSteps
      ? (index === 0 ? "安装 APK" : "启动应用")
      : preparing
        ? "准备依赖"
        : job.androidInstalled
          ? (index === 0 ? "安装 APK" : "启动应用")
          : job.entry.run.configuration.target.name;
    if (!postSteps && !job.androidInstalled) {
      const relativeCwd = preparing ? job.plan.command.preparation![index]!.cwd : job.plan.command.cwd;
      if (!this.#sameRoot(job.workspace.root) || resolveWithin(job.workspace.root, relativeCwd) !== invocation.cwd) {
        throw new Error("工作区或命令目录已变化，请刷新");
      }
      job.plan.checkJsScope?.(preparing ? "install" : "script");
      assertPackageBindings(invocation);
    }
    if (preparing || index > 0 || postSteps || job.androidInstalled) {
      this.#append(job, "stdout", `\n[${phase}] ${JSON.stringify([invocation.executable, ...invocation.args])}\n`);
    }
    const probeAdapter = (preparing || postSteps) ? undefined : job.plan.nativeProbe?.adapter;
    const gradle = probeAdapter === "gradle" ? gradleProbe(job.plan.nativeProbe?.filter) : undefined;
    const cargo = !preparing && !postSteps && job.plan.cargoReport ? cargoMessages(job) : undefined;
    let xcodeOutput: string | undefined = "";
    job.process = launch(invocation, (stream, text) => {
      if (stream === "stdout") {
        gradle?.push(text);
        if (probeAdapter === "xcode" && xcodeOutput !== undefined) {
          xcodeOutput = xcodeOutput.length + text.length <= XCODE_PROBE_CHARS ? xcodeOutput + text : undefined;
        }
      }
      this.#append(job, stream, stream === "stdout" && cargo ? cargo(text) : text);
    });
    void job.process.done.then((exit) => {
      if (cargo) this.#append(job, "stdout", cargo("\n"));
      const stopping = !this.#active || ["stopping", "interrupted"].includes(job.entry.run.status);

      // Multi-step progression (preparation steps or post-build adb install/launch steps)
      if (!stopping && !exit.stopped && exit.code === 0 && !exit.error && index < steps.length - 1) {
        try { this.#step(job, steps, index + 1, postSteps); }
        catch (error) { this.#finish(job, "failed", (error as Error).message); this.#pump(); }
        return;
      }

      const description = exit.error ?? (exit.signal ? `信号 ${exit.signal}` : `退出码 ${exit.code}`);
      let status: Run["status"] = (exit.stopped || stopping) ? "stopped" : exit.code === 0 && !exit.error ? "success" : "failed";
      let result = preparing ? `依赖准备未完成：${description}` : postSteps ? `${phase}：${description}` : description;

      if (status === "success" && !this.#sameRoot(job.workspace.root)) {
        status = "failed";
        result = "工作区路径已变化，无法确认产物或探测结果";
      }

      // Post-Gradle Android build artifact discovery + optional ADB install & launch
      if (status === "success" && !postSteps && job.plan.androidBuild && (job.plan.androidBuild.action === "build" || job.plan.androidBuild.action === "run")) {
        const ab = job.plan.androidBuild;
        const outputs = discoverAndroidBuildOutputs(job.workspace.root, ab.module.dir, ab.variant, ab.format, job.entry.run.startedAt);
        if (outputs.length) {
          const recorded = this.#artifacts.record(job.workspace.id, job.workspace.root, outputs.map((item) => ({
            runId: job.entry.run.id,
            runSequence: job.entry.run.sequence,
            adapter: "android" as const,
            project: job.entry.run.configuration.target.project,
            targetName: `${ab.module.path} (${ab.variant})`,
            module: ab.module.path,
            variant: ab.variant,
            applicationId: item.applicationId ?? ab.module.applicationId,
            launcherActivity: ab.module.launcherActivity,
            versionName: item.versionName,
            versionCode: item.versionCode,
            kind: item.kind,
            name: item.name,
            sourcePath: item.sourcePath,
            archive: true,
          })), job.workspace.legacyIds);
          job.entry.run.rememberedArtifactIds = recorded.map((r) => r.id);
          job.entry.artifacts = outputs.map((o) => ({ path: o.sourcePath, state: "new" as const, origin: "native" as const }));
          result += `；已归档 ${recorded.length} 个 ${ab.format.toUpperCase()} 产物`;

          if (ab.action === "run" && ab.deviceSerial && ab.adbPath && ab.sdkRoot) {
            const primary = recorded[0];
            const apkFile = primary?.storedPath ?? resolveWithin(job.workspace.root, outputs[0]!.sourcePath);
            const installSteps = androidInstallInvocations({
              adbPath: ab.adbPath,
              sdkRoot: ab.sdkRoot,
              cwd: job.workspace.root,
              deviceSerial: ab.deviceSerial,
              apkPath: apkFile,
              applicationId: primary?.applicationId ?? ab.module.applicationId,
              launcherActivity: ab.module.launcherActivity,
              launchApp: true,
              env: ab.env,
            });
            try {
              this.#step(job, installSteps, 0, installSteps);
              return;
            } catch (error) {
              this.#finish(job, "failed", (error as Error).message);
              this.#pump();
              return;
            }
          }
        } else if (ab.action === "run") {
          status = "failed";
          result = "Gradle 构建成功，但未在输出目录找到 APK 文件，无法安装运行";
        }
      } else if (status === "success" && postSteps) {
        result = "已构建、归档并安装启动到目标设备";
      } else if (status === "success" && job.androidInstalled) {
        result = "已从产物库安装到目标设备";
      }

      if (status === "success" && job.plan.configure) {
        const { base, dir, stamp, tool } = job.plan.configure;
        try { finishCmake(job.workspace.root, job.entry.run.configuration.target.project, base, dir, stamp, tool); result += "；CMake File API 已就绪"; }
        catch (error) { status = "failed"; result = (error as Error).message; }
      }

      if (status === "success" && job.plan.nativeProbe) {
        const { stamp, context, tool, filter, options, gradleScope, xcodeScope } = job.plan.nativeProbe;
        try {
          if (xcodeOutput === undefined) throw new Error("探测输出超过读取上限");
          const reported = gradle ? gradle.finish() : parseXcodeProbe(xcodeOutput);
          const key = job.entry.run.configuration.target;
          const allTargets = discoverProjects(job.workspace.root).targets;
          const probe = allTargets.find((t) => targetId(t) === targetId(key) && t.stamp === stamp);
          if (!probe) throw new Error("探测期间项目声明已变化，请重新探测");
          const confirmed = probe.adapter === "android"
            ? reported.names
            : reported.names.filter((name) => nativeTarget(probe, name));
          if (gradleScope) {
            const current = this.#gradleScope(job.workspace, probe);
            const tools = toolchains(probe, this.environment, new Map(), job.workspace.root);
            const effective = tools.find((candidate) => candidate.signature === tool);
            if (current.directory !== gradleScope.directory || !effective) {
              throw new Error("探测期间 Gradle 目录、声明或工具发生变化，请重新探测");
            }
            const shareable = !!effective.gradlePersistent && !probe.gradle?.volatile && !options.some((opt) => opt.startsWith("-D") || opt.startsWith("-Porg.gradle."));
            this.#gradle.publish(current, { context, tool, filter, names: confirmed, limited: reported.limited }, shareable);
            Object.assign(job.entry, { probeStamp: stamp, probeContext: context, probeRoot: current.directory, probeFilter: filter ? digest(filter) : undefined, probeOptions: options });
          } else {
            const currentXcode = xcodeScope ?? this.#xcodeScope(job.workspace, probe);
            this.#xcode.publish(
              currentXcode,
              { context, tool, options, names: confirmed, limited: reported.limited },
              this.#session,
            );
            job.entry.probeStamp = stamp;
            job.entry.probeRoot = job.workspace.root;
            Object.assign(job.entry, { probeContext: context, probeTool: tool, probeFilter: filter, probeOptions: options, probeSession: this.#session });
          }
          job.entry.run.confirmedTargets = confirmed;
          if (reported.limited) job.entry.run.confirmedTargetsLimited = true;
          result += reported.limited
            ? `；已持久同步 ${confirmed.length} 个目标（部分条目已截断）`
            : `；已持久同步 ${confirmed.length} 个目标`;
        } catch (error) { status = "failed"; result = (error as Error).message; }
      }

      this.#finish(job, status, result);
      this.#pump();
    });
  }

  #append(job: Job, stream: Log["stream"], text: string) {
    const { entry } = job;
    if (!text) return;
    text = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, "");
    const beforeCursor = entry.cursor;
    for (let offset = 0; offset < text.length; offset += 2048) entry.rows.push({ cursor: ++entry.cursor, stream, text: text.slice(offset, offset + 2048) });
    const addedRows = entry.cursor - beforeCursor;
    let size = entry.rows.reduce((total, row) => total + row.text.length, 0);
    while (entry.rows.length > LOG_ROWS || size > LOG_CHARS) size -= entry.rows.shift()?.text.length ?? 0;
    if (!job.flush) job.flush = setTimeout(() => { job.flush = undefined; this.#checkpoint(job); }, 500);
    if (addedRows > 0) this.#scheduleLogFlush(job.workspace.id, entry, addedRows, text.length);
  }

  #sameRoot(root: string) {
    try { return workspaceRoot(root) === root; }
    catch { return false; }
  }

  #harvestGenericArtifacts(job: Job) {
    const { run } = job.entry;
    if (job.plan.androidBuild || job.androidInstalled || job.plan.operation || job.plan.action === "clean" || job.plan.action === "sync") return;
    const candidates: ArtifactRecordInput[] = [];
    const seen = new Set<string>();
    const addCandidate = (relPath: string, preferArchive: boolean) => {
      if (seen.has(relPath) || candidates.length >= 16) return;
      // Skip compiler intermediate metadata files (e.g. Cargo .rmeta / .d files)
      if (/\.(?:rmeta|d|o|obj)$/iu.test(relPath)) return;
      try {
        const abs = resolveWithin(job.workspace.root, relPath);
        const st = lstatSync(abs);
        if (!st.isFile() && !st.isDirectory()) return;
        const isExec = st.isFile() && (st.mode & 0o111) !== 0;
        const kind = classifyArtifactKind(relPath, st.isDirectory(), isExec);
        seen.add(relPath);
        candidates.push({
          runId: run.id,
          runSequence: run.sequence,
          adapter: run.configuration.target.adapter,
          project: run.configuration.target.project,
          targetName: run.configuration.target.name,
          kind,
          name: basename(relPath),
          sourcePath: relPath,
          archive: preferArchive && st.isFile() && (kind === "apk" || kind === "aab" || kind === "aar" || kind === "bundle" || (kind === "binary" && isExec)),
        });
      } catch { /* Skip non-workspace or unreadable entries. */ }
    };

    // Prioritize Cargo/CMake native reported binaries
    for (const rel of job.reported ?? []) addCandidate(rel, true);
    for (const item of job.entry.artifacts) {
      if (item.state === "new" || item.state === "changed") {
        addCandidate(item.path, item.origin !== "hint");
      }
    }
    const kindRank: Record<ArtifactKind, number> = { apk: 0, aab: 1, aar: 2, binary: 3, bundle: 4, directory: 5, file: 6 };
    candidates.sort((a, b) => kindRank[a.kind] - kindRank[b.kind] || (a.name ?? "").localeCompare(b.name ?? ""));
    const top = candidates.slice(0, 8);
    if (top.length) {
      const recorded = this.#artifacts.record(job.workspace.id, job.workspace.root, top, job.workspace.legacyIds);
      if (recorded.length) job.entry.run.rememberedArtifactIds = recorded.map((r) => r.id);
    }
  }

  #finish(job: Job, status: Run["status"], result: string) {
    if (job.flush) { clearTimeout(job.flush); job.flush = undefined; }
    if (job.stopTimer) { clearTimeout(job.stopTimer); job.stopTimer = undefined; }
    if (job.before && !this.#sameRoot(job.workspace.root)) job.entry.artifactsLimited = true;
    else if (job.before && job.plan.androidBuild && job.plan.outputs.length) {
      const found = changes(job.before, observe(job.workspace.root, job.plan.outputs));
      const existing = new Set(job.entry.artifacts.map((a) => a.path));
      for (const item of found.artifacts) {
        if (!existing.has(item.path)) job.entry.artifacts.push(item);
      }
      job.entry.artifactsLimited = job.entry.artifactsLimited || found.artifactsLimited;
    } else if (job.before && !job.plan.androidBuild) {
      const found = changes(job.before, observe(job.workspace.root, job.plan.outputs));
      for (const item of found.artifacts) if (job.plan.hints.some((hint) => item.path === hint || item.path.startsWith(hint + "/")) &&
          !job.entry.run.configuration.artifacts.some((path) => item.path === path || item.path.startsWith(path + "/"))) item.origin = "hint";
      const observed = new Set(found.artifacts.map(({ path }) => path));
      const reported = observe(job.workspace.root, [...(job.reported ?? [])].filter((path) => !observed.has(path)));
      for (const [path, observation] of reported.files) if (observation && typeof observation === "object" && !observation.directory) {
        found.artifacts.push({ path, state: "existing", origin: "native" });
      }
      job.entry.artifacts = found.artifacts;
      job.entry.artifactsLimited = found.artifactsLimited || !!job.reportLimited || reported.limited;
    }
    if (status === "success" && this.#sameRoot(job.workspace.root)) {
      this.#harvestGenericArtifacts(job);
    }
    Object.assign(job.entry.run, { status, result, endedAt: Date.now() });
    this.#checkpoint(job);
    const jobIndex = this.#jobs.indexOf(job);
    if (jobIndex >= 0) this.#jobs.splice(jobIndex, 1);
    this.#emitRunState(job.workspace.id, job.entry, true);
    this.#emitRuns(job.workspace.id);
    this.#refreshScopeStatus(job.workspace, job.entry.run, job.entry.origin);
    this.#notifyFinished(job.workspace, { ...job.entry.run }, job.entry.origin);
  }

  stop(w: Workspace, id: string) {
    const entry = this.#entry(w, id);
    const job = this.#jobs.find((j) => j.entry === entry);
    if (!job) return { ...entry.run };
    this.#stop(job);
    this.#pump();
    return { ...entry.run };
  }

  #stop(job: Job) {
    if (!job.process) { this.#finish(job, "stopped", "已移出队列"); return; }
    if (job.entry.run.status !== "stopping" && job.entry.run.status !== "interrupted") {
      job.entry.run.status = "stopping";
      job.process.stop();
      job.stopTimer = setTimeout(() => {
        Object.assign(job.entry.run, { status: "interrupted", result: "未能确认进程组退出；暂不释放输出占用" });
        this.#checkpoint(job);
        this.#emitRunState(job.workspace.id, job.entry);
        this.#emitRuns(job.workspace.id);
        this.#refreshScopeStatus(job.workspace, job.entry.run, job.entry.origin);
      }, 5000);
      job.stopTimer.unref();
      this.#checkpoint(job);
      this.#emitRunState(job.workspace.id, job.entry);
      this.#emitRuns(job.workspace.id);
      this.#refreshScopeStatus(job.workspace, job.entry.run, job.entry.origin);
    }
  }

  close() {
    if (this.#closing) return this.#closing;
    this.#active = false;
    this.#closeSubscribers();
    for (const job of [...this.#jobs]) this.#stop(job);
    for (const probe of this.#probes) probe.stop();
    const settling = [...this.#probes, ...this.#jobs.flatMap((job) => job.process ? [job.process] : [])];
    this.#closing = new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 5500);
      void Promise.allSettled(settling.map((p) => p.done)).then(() => { clearTimeout(timeout); resolve(); });
    });
    return this.#closing;
  }
}
