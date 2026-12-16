import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const adapter = z.enum(["android", "npm", "pnpm", "cargo", "cmake", "tauri", "gradle", "xcode"]);
const path = z.string().min(1).max(1024);
const targetKey = z.object({ adapter, project: path, name: z.string().min(1).max(256) });

export const androidModule = z.object({
  path: z.string().min(1).max(256),
  dir: path,
  kind: z.enum(["application", "library", "dynamic-feature"]),
  kmpLibrary: z.boolean().optional(),
  applicationId: z.string().max(256).optional(),
  namespace: z.string().max(256).optional(),
  launcherActivity: z.string().max(256).optional(),
  variants: z.array(z.string().min(1).max(128)).min(1).max(64),
  defaultVariant: z.string().min(1).max(128),
});

export const androidProjectInfo = z.object({
  modules: z.array(androidModule).max(128),
  defaultModule: z.string().min(1).max(256).optional(),
  syncedAt: z.number().optional(),
  stale: z.boolean().optional(),
  sdkRoot: z.string().optional(),
  compileSdk: z.string().optional(),
  agpVersion: z.string().optional(),
});

export const gradleSyncInfo = z.object({
  syncedAt: z.number().optional(),
  stale: z.boolean().optional(),
  taskCount: z.number().int().nonnegative().optional(),
});

export const target = targetKey.extend({
  source: path,
  outputs: z.array(path).max(16),
  operation: z.literal("probe").optional(),
  confirmed: z.boolean().optional(),
  probeOptions: z.array(z.string()).optional(),
  blocked: z.string().optional(),
  android: androidProjectInfo.optional(),
  gradleSync: gradleSyncInfo.optional(),
  supportsClean: z.boolean().optional(),
  supportsSync: z.boolean().optional(),
});

const token = z.string().max(4096).refine((s) => !/[\x00-\x1f\x7f]/u.test(s));
const toolId = z.string().max(64);
const gradleRuntime = z.object({
  status: z.enum(["compatible", "incompatible", "unknown"]),
  reason: z.string(),
});
const androidSdkSummary = z.object({
  root: z.string(),
  platforms: z.array(z.string()),
  buildTools: z.array(z.string()),
  adbPath: z.string().optional(),
  emulatorPath: z.string().optional(),
});

export const candidate = z.object({
  id: toolId,
  label: z.string(),
  paths: z.array(path),
  requirement: z.string(),
  version: z.string().optional(),
  checkError: z.string().optional(),
  gradleRuntime: gradleRuntime.optional(),
  androidSdk: androidSdkSummary.optional(),
  probeOptions: z.array(token).max(64).optional(),
});

export const actionKind = z.enum(["build", "sync", "run", "clean", "probe"]);

export const androidSelection = z.object({
  module: z.string().min(1).max(256),
  variant: z.string().min(1).max(128),
  format: z.enum(["apk", "aab"]).default("apk"),
  deviceSerial: z.string().min(1).max(128).optional(),
});

export const config = z.object({
  target: targetKey,
  tool: toolId,
  options: z.array(token).max(64),
  artifacts: z.array(path).max(8),
  action: actionKind.optional(),
  android: androidSelection.optional(),
});

export const saved = config.extend({ name: z.string().trim().min(1).max(64) });
export const PROBE_TARGET_LIMIT = 256;
export const WORKSPACE_TARGET_LIMIT = 512;
const commandStep = z.object({ cwd: path, argv: z.array(z.string()) });
export const command = commandStep.extend({
  tool: candidate,
  source: path,
  preparation: z.array(commandStep).max(6).optional(),
  notes: z.array(z.string()).optional(),
});
export const status = z.enum(["queued", "running", "stopping", "success", "failed", "stopped", "interrupted"]);
export const run = z.object({
  id: z.uuid(),
  sequence: z.number().int(),
  status,
  configuration: config,
  command,
  fingerprint: z.string(),
  operation: target.shape.operation,
  action: actionKind.optional(),
  confirmedTargets: z.array(z.string()).max(PROBE_TARGET_LIMIT).optional(),
  confirmedTargetsLimited: z.boolean().optional(),
  rememberedArtifactIds: z.array(z.string()).optional(),
  createdAt: z.number(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  result: z.string().optional(),
});

export const artifact = z.object({
  path,
  state: z.enum(["new", "changed", "existing", "missing", "removed", "unavailable"]),
  origin: z.enum(["hint", "native"]).optional(),
});

export const artifactKind = z.enum(["apk", "aab", "aar", "binary", "bundle", "directory", "file"]);
export const rememberedArtifact = z.object({
  id: z.string().min(1).max(64),
  runId: z.uuid(),
  runSequence: z.number().int(),
  adapter,
  project: path,
  targetName: z.string().min(1).max(256),
  module: z.string().max(256).optional(),
  variant: z.string().max(128).optional(),
  applicationId: z.string().max(256).optional(),
  launcherActivity: z.string().max(256).optional(),
  versionName: z.string().max(128).optional(),
  versionCode: z.number().int().optional(),
  kind: artifactKind,
  name: z.string().min(1).max(256),
  sourcePath: path,
  storedPath: z.string().optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
  sha256: z.string().optional(),
  createdAt: z.number(),
  pinned: z.boolean().default(false),
  note: z.string().max(200).optional(),
  exists: z.boolean().default(true),
});

export const androidDevice = z.object({
  serial: z.string().min(1).max(128),
  state: z.enum(["device", "offline", "unauthorized", "bootloader", "unknown"]),
  model: z.string().optional(),
  product: z.string().optional(),
  isEmulator: z.boolean(),
  avdName: z.string().optional(),
});

export const androidDeviceSnapshot = z.object({
  sdkRoot: z.string().optional(),
  adbPath: z.string().optional(),
  emulatorPath: z.string().optional(),
  devices: z.array(androidDevice),
  avds: z.array(z.string()),
  issues: z.array(z.string()),
});

export const log = z.object({ cursor: z.number().int().nonnegative(), stream: z.enum(["stdout", "stderr"]), text: z.string() });
const workspaceIdField = z.string().min(1).max(256);
const directoryPathField = z.string().min(1).max(2048);
export const scope = z.object({
  workspaceId: workspaceIdField.optional(),
  directory: directoryPathField.optional(),
});
export const planInput = scope.extend({ configuration: config });
export const runInput = scope.extend({ id: z.uuid() });
export const recentDirectoryEntry = z.object({
  path: directoryPathField,
  name: z.string().min(1).max(256),
  exists: z.boolean(),
});
export const projectDirectoryEntry = z.object({
  path: directoryPathField,
  name: z.string().min(1).max(256),
  projectName: z.string().max(256).optional(),
  kind: z.enum(["project", "workspace"]),
  projectKind: z.enum(["git", "non_git", "directory"]).optional(),
  workspaceId: workspaceIdField.optional(),
  exists: z.boolean(),
});
export const navTab = z.enum(["targets", "artifacts", "saved"]);
export const detailTab = z.enum(["output", "artifacts"]);
export const uiPreferences = z.object({
  selection: z.string().max(1024).optional(),
  android: androidSelection.optional(),
  dockHeight: z.number().finite().positive().max(4000).optional(),
  sidebarWidth: z.number().finite().positive().max(4000).optional(),
  nav: navTab.optional(),
  detailTab: detailTab.optional(),
  runId: z.uuid().optional(),
});

export const directoryStateResult = z.object({
  lastDirectory: directoryPathField.optional(),
  lastDirectoryValid: z.boolean(),
  homePath: directoryPathField,
  recentDirectories: z.array(recentDirectoryEntry),
  projects: z.array(projectDirectoryEntry),
  preferences: z.record(z.string(), uiPreferences).default({}),
});
export const selectDirectoryResult = z.object({
  directory: directoryPathField,
  name: z.string().min(1).max(256),
  recentDirectories: z.array(recentDirectoryEntry),
});
export const saveScreenPrefsResult = z.object({
  directory: directoryPathField,
  preferences: uiPreferences,
});
export const browseDirectoryEntry = z.object({
  name: z.string().min(1).max(512),
  path: directoryPathField,
  hasProjectMarker: z.boolean().optional(),
});
export const browseDirectoryResult = z.object({
  currentPath: directoryPathField,
  parentPath: directoryPathField.nullable(),
  homePath: directoryPathField,
  breadcrumbs: z.array(z.object({ name: z.string().min(1).max(512), path: directoryPathField })),
  entries: z.array(browseDirectoryEntry),
  truncated: z.boolean(),
});
const submitted = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("started"), run }),
  z.object({ kind: z.literal("changed"), command, fingerprint: z.string() }),
]);

function rpc<I extends z.ZodType, O extends z.ZodType>(name: string, input: I, output: O) {
  return defineRpc({ name: `zeonest.build-workbench.${name}`, input, output });
}
function subscription<I extends z.ZodType, E extends z.ZodType>(name: string, input: I, event: E) {
  return defineSubscription({ name: `zeonest.build-workbench.${name}`, input, event });
}

export const discover = rpc("discover", scope, z.object({
  targets: z.array(target),
  notices: z.array(z.string()),
  configurations: z.array(saved),
}));
export const tools = rpc("tools", scope.extend({ target: targetKey }), z.object({
  candidates: z.array(candidate),
  requirement: z.string(),
  issues: z.array(z.string()),
  selected: toolId.optional(),
}));
export const selectTool = rpc("select-tool", scope.extend({ target: targetKey, tool: toolId }), z.object({ selected: toolId }));
export const verify = rpc("verify", planInput, candidate);
export const preview = rpc("preview", planInput, z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ready"), command, fingerprint: z.string() }),
  z.object({ kind: z.literal("invalid"), field: z.enum(["options", "artifacts"]), message: z.string() }),
]));
export const save = rpc("save", scope.extend({ configuration: saved }), z.array(saved));
export const remove = rpc("remove", scope.extend({ name: saved.shape.name }), z.array(saved));
export const start = rpc("start", planInput.extend({ fingerprint: z.string().length(64) }), submitted);
export const retry = rpc("retry", runInput.extend({ fingerprint: z.string().length(64).optional(), previewOnly: z.boolean().optional() }), submitted);
export const stop = rpc("stop", runInput, run);

export const androidDevices = rpc("android-devices", scope, androidDeviceSnapshot);
export const androidLaunchEmulator = rpc("android-launch-emulator", scope.extend({ avd: z.string().min(1).max(128) }), z.object({
  started: z.boolean(),
  message: z.string(),
}));
export const androidStopApp = rpc("android-stop-app", scope.extend({
  deviceSerial: z.string().min(1).max(128),
  applicationId: z.string().min(1).max(256),
}), z.object({
  stopped: z.boolean(),
  message: z.string(),
}));

export const artifactsList = rpc("artifacts-list", scope, z.array(rememberedArtifact));
export const artifactUpdate = rpc("artifact-update", scope.extend({
  id: z.string().min(1).max(64),
  pinned: z.boolean().optional(),
  note: z.string().max(200).optional(),
}), z.array(rememberedArtifact));
export const artifactDelete = rpc("artifact-delete", scope.extend({ id: z.string().min(1).max(64) }), z.array(rememberedArtifact));
export const artifactReveal = rpc("artifact-reveal", scope.extend({ id: z.string().min(1).max(64) }), z.object({
  revealed: z.boolean(),
  path: z.string(),
}));
export const artifactInstall = rpc("artifact-install", scope.extend({
  id: z.string().min(1).max(64),
  deviceSerial: z.string().min(1).max(128),
  launch: z.boolean().default(true),
}), z.object({
  kind: z.literal("started"),
  run,
}));

export const directoryState = rpc("directory-state", z.object({}), directoryStateResult);
export const selectDirectory = rpc("select-directory", z.object({ directory: directoryPathField }), selectDirectoryResult);
export const saveScreenPrefs = rpc("save-screen-prefs", z.object({
  directory: directoryPathField,
  preferences: uiPreferences,
}), saveScreenPrefsResult);
export const browseDirectory = rpc("browse-directory", z.object({
  path: z.string().max(2048).optional(),
  showHidden: z.boolean().optional(),
}), browseDirectoryResult);

export const scopeStatusLatest = z.object({
  id: z.uuid(),
  sequence: z.number().int(),
  status,
  action: actionKind.optional(),
  operation: target.shape.operation,
  targetName: z.string().max(256),
  createdAt: z.number(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  workspaceId: workspaceIdField.optional(),
  directory: directoryPathField.optional(),
});
export const scopeStatusEntry = z.object({
  root: directoryPathField,
  workspaceIds: z.array(workspaceIdField),
  runningCount: z.number().int().nonnegative(),
  queuedCount: z.number().int().nonnegative(),
  stoppingCount: z.number().int().nonnegative(),
  latest: scopeStatusLatest.optional(),
});
export const statusEvent = z.object({
  kind: z.literal("snapshot"),
  scopes: z.array(scopeStatusEntry),
});

export const runsEvent = z.object({
  kind: z.literal("snapshot"),
  runs: z.array(run),
});
export const runEvent = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("snapshot"),
    run,
    rows: z.array(log),
    cursor: z.number().int().nonnegative(),
    truncated: z.boolean(),
    artifacts: z.array(artifact),
    artifactsLimited: z.boolean(),
  }),
  z.object({
    kind: z.literal("append"),
    rows: z.array(log),
    cursor: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
  z.object({
    kind: z.literal("state"),
    run,
    artifacts: z.array(artifact),
    artifactsLimited: z.boolean(),
  }),
]);
export const watchRuns = subscription("runs", scope, runsEvent);
export const watchRun = subscription("run", runInput, runEvent);
export const watchStatus = subscription("status", z.object({}), statusEvent);

export const NOTIFICATION_KIND = "build-workbench-run" as const;
export const notificationData = z.object({
  kind: z.literal(NOTIFICATION_KIND),
  workspaceId: workspaceIdField.optional(),
  directory: directoryPathField.optional(),
  runId: z.uuid(),
});

export type WorkbenchScope = z.infer<typeof scope>;
export type NavTab = z.infer<typeof navTab>;
export type DetailTabKind = z.infer<typeof detailTab>;
export type UiPreferences = z.infer<typeof uiPreferences>;
export type RecentDirectoryEntry = z.infer<typeof recentDirectoryEntry>;
export type ProjectDirectoryEntry = z.infer<typeof projectDirectoryEntry>;
export type DirectoryStateResult = z.infer<typeof directoryStateResult>;
export type SelectDirectoryResult = z.infer<typeof selectDirectoryResult>;
export type SaveScreenPrefsResult = z.infer<typeof saveScreenPrefsResult>;
export type BrowseDirectoryEntry = z.infer<typeof browseDirectoryEntry>;
export type BrowseDirectoryResult = z.infer<typeof browseDirectoryResult>;
export type ScopeStatusLatest = z.infer<typeof scopeStatusLatest>;
export type ScopeStatusEntry = z.infer<typeof scopeStatusEntry>;
export type StatusEvent = z.infer<typeof statusEvent>;

export type Adapter = z.infer<typeof adapter>;
export type ActionKind = z.infer<typeof actionKind>;
export type AndroidModule = z.infer<typeof androidModule>;
export type AndroidProjectInfo = z.infer<typeof androidProjectInfo>;
export type AndroidSelection = z.infer<typeof androidSelection>;
export type AndroidDevice = z.infer<typeof androidDevice>;
export type AndroidDeviceSnapshot = z.infer<typeof androidDeviceSnapshot>;
export type GradleSyncInfo = z.infer<typeof gradleSyncInfo>;
export type TargetKey = z.infer<typeof targetKey>;
export type Target = z.infer<typeof target>;
export type Candidate = z.infer<typeof candidate>;
export type Configuration = z.infer<typeof config>;
export type Saved = z.infer<typeof saved>;
export type Command = z.infer<typeof command>;
export type Run = z.infer<typeof run>;
export type Artifact = z.infer<typeof artifact>;
export type ArtifactKind = z.infer<typeof artifactKind>;
export type RememberedArtifact = z.infer<typeof rememberedArtifact>;
export type Log = z.infer<typeof log>;
export type RunsEvent = z.infer<typeof runsEvent>;
export type RunEvent = z.infer<typeof runEvent>;
export type NotificationData = z.infer<typeof notificationData>;

export const targetId = ({ adapter, project, name }: TargetKey) => JSON.stringify([adapter, project, name]);
export const live = (s: Run["status"]) => s === "queued" || s === "running" || s === "stopping";
export const retryable = (s: Run["status"]) => s === "failed" || s === "stopped" || s === "interrupted";
export const terminal = (r: Pick<Run, "status" | "endedAt">) => r.endedAt !== undefined || (!live(r.status) && r.status !== "interrupted");
