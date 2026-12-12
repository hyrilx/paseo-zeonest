import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { mirrorEngineSchema } from "./settings";

const rpc = <I extends z.ZodType, O extends z.ZodType>(name: string, input: I, output: O) =>
  defineRpc({ name: `zeonest.android-workbench.${name}`, input, output });

const sub = <I extends z.ZodType, E extends z.ZodType>(name: string, input: I, event: E) =>
  defineSubscription({ name: `zeonest.android-workbench.${name}`, input, event });

export const VALID_DEVICE_SERIAL_RE = /^[A-Za-z0-9.:_@/-]{1,128}$/u;
export const VALID_AVD_NAME_RE = /^[\w.-]{1,128}$/u;
export const VALID_PACKAGE_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/u;
export const VALID_WIRELESS_ADDR_RE = /^[A-Za-z0-9._:-]{1,128}$/u;

export const MAX_BROWSER_TRANSFER_BYTES = 32 * 1024 * 1024; // 32 MiB
export const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024; // 1 MiB
export const MAX_IMAGE_PREVIEW_BYTES = 8 * 1024 * 1024; // 8 MiB
export const MAX_HEX_PREVIEW_BYTES = 64 * 1024; // 64 KiB
export const MAX_LOGCAT_PRESETS = 24;

// ---- Tool Environment & Devices ----

export const toolBinaryInfoSchema = z.object({
  path: z.string(),
  version: z.string().optional(),
  source: z.enum(["config", "env", "sdk", "path", "system"]),
});

export const scrcpyToolInfoSchema = toolBinaryInfoSchema.extend({
  serverPath: z.string().optional(),
  majorVersion: z.number().int().optional(),
});

export const toolProbeResultSchema = z.object({
  sdkRoot: z.string().optional(),
  adb: toolBinaryInfoSchema.optional(),
  emulator: toolBinaryInfoSchema.optional(),
  scrcpy: scrcpyToolInfoSchema.optional(),
  issues: z.array(z.string()),
});
export type ToolProbeResult = z.infer<typeof toolProbeResultSchema>;

export const deviceStateSchema = z.enum(["device", "offline", "unauthorized", "bootloader", "recovery", "unknown"]);
export type DeviceState = z.infer<typeof deviceStateSchema>;

export const androidDeviceSchema = z.object({
  serial: z.string(),
  state: deviceStateSchema,
  model: z.string().optional(),
  product: z.string().optional(),
  deviceName: z.string().optional(),
  transportId: z.string().optional(),
  isEmulator: z.boolean(),
  isWireless: z.boolean(),
  avdName: z.string().optional(),
  androidVersion: z.string().optional(),
  apiLevel: z.string().optional(),
  abi: z.string().optional(),
  resolution: z.string().optional(),
  batteryLevel: z.number().int().min(0).max(100).optional(),
});
export type AndroidDevice = z.infer<typeof androidDeviceSchema>;

export const deviceListResultSchema = z.object({
  tools: toolProbeResultSchema,
  devices: z.array(androidDeviceSchema),
  avds: z.array(z.string()),
  issues: z.array(z.string()),
});
export type DeviceListResult = z.infer<typeof deviceListResultSchema>;

export const deviceProcessSchema = z.object({
  pid: z.number().int(),
  uid: z.string().optional(),
  name: z.string(),
});
export type DeviceProcess = z.infer<typeof deviceProcessSchema>;

// ---- Logcat ----

export const logLevelSchema = z.enum(["V", "D", "I", "W", "E", "A"]);
export type LogLevel = z.infer<typeof logLevelSchema>;

export const logcatBufferSchema = z.enum(["main", "system", "crash", "events", "radio"]);
export type LogcatBuffer = z.infer<typeof logcatBufferSchema>;

export const logcatEntrySchema = z.object({
  id: z.number().int(),
  timestamp: z.string(),
  epochMs: z.number().optional(),
  pid: z.number().int(),
  tid: z.number().int(),
  uid: z.string().optional(),
  packageName: z.string().optional(),
  level: logLevelSchema,
  tag: z.string(),
  message: z.string(),
  raw: z.string(),
});
export type LogcatEntry = z.infer<typeof logcatEntrySchema>;

export const logcatDensitySchema = z.enum(["standard", "compact", "custom"]);
export type LogcatDensity = z.infer<typeof logcatDensitySchema>;

export const logcatColorSchemeSchema = z.enum(["android-studio", "high-contrast", "minimal"]);
export type LogcatColorScheme = z.infer<typeof logcatColorSchemeSchema>;

export const logcatTimestampModeSchema = z.enum(["full", "time", "off"]);
export type LogcatTimestampMode = z.infer<typeof logcatTimestampModeSchema>;

export const logcatLineSpacingSchema = z.enum(["tight", "normal", "relaxed"]);
export type LogcatLineSpacing = z.infer<typeof logcatLineSpacingSchema>;

export const logcatStyleSchema = z.object({
  density: logcatDensitySchema.default("standard"),
  colorScheme: logcatColorSchemeSchema.default("android-studio"),
  fontSize: z.number().int().min(10).max(18).default(12),
  lineSpacing: logcatLineSpacingSchema.default("normal"),
  softWrap: z.boolean().default(false),
  showTimestamp: logcatTimestampModeSchema.default("time"),
  showPidTid: z.boolean().default(true),
  showPackage: z.boolean().default(true),
  showTag: z.boolean().default(true),
  showLevelBadge: z.boolean().default(true),
  showLineNumbers: z.boolean().default(false),
  colorizeTags: z.boolean().default(true),
});
export type LogcatStyle = z.infer<typeof logcatStyleSchema>;

export const DEFAULT_LOGCAT_STYLE: LogcatStyle = logcatStyleSchema.parse({});

export const logcatPresetSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(64),
  query: z.string().max(512),
});
export type LogcatPreset = z.infer<typeof logcatPresetSchema>;

export const DEFAULT_EXPLORER_BOOKMARKS = [
  "/sdcard",
  "/sdcard/Download",
  "/sdcard/DCIM",
  "/data/local/tmp",
] as const;

export const workbenchStateSchema = z.object({
  version: z.literal(1).default(1),
  lastDeviceSerial: z.string().optional(),
  logcatStyle: logcatStyleSchema.default(DEFAULT_LOGCAT_STYLE),
  logcatPresets: z.array(logcatPresetSchema).max(MAX_LOGCAT_PRESETS).default([]),
  explorerShowHidden: z.boolean().default(false),
  explorerBookmarks: z.array(z.string()).max(16).default([...DEFAULT_EXPLORER_BOOKMARKS]),
  mirrorDocked: z.boolean().default(false),
});
export type WorkbenchState = z.infer<typeof workbenchStateSchema>;

export const DEFAULT_WORKBENCH_STATE: WorkbenchState = workbenchStateSchema.parse({});

export const logcatEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("batch"),
    entries: z.array(logcatEntrySchema),
    processes: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    kind: z.literal("status"),
    state: z.enum(["connected", "cleared", "error"]),
    message: z.string().optional(),
  }),
]);
export type LogcatStreamEvent = z.infer<typeof logcatEventSchema>;

// ---- Device File Explorer ----

export const explorerEntryKindSchema = z.enum(["file", "directory", "symlink", "other"]);
export type ExplorerEntryKind = z.infer<typeof explorerEntryKindSchema>;

export const explorerEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  kind: explorerEntryKindSchema,
  size: z.number().nonnegative(),
  permissions: z.string(),
  owner: z.string().optional(),
  group: z.string().optional(),
  modifiedAt: z.string(),
  symlinkTarget: z.string().optional(),
  isHidden: z.boolean(),
});
export type ExplorerEntry = z.infer<typeof explorerEntrySchema>;

export const explorerListResultSchema = z.object({
  path: z.string(),
  resolvedPath: z.string(),
  entries: z.array(explorerEntrySchema),
  runAsPackage: z.string().optional(),
  warning: z.string().optional(),
});
export type ExplorerListResult = z.infer<typeof explorerListResultSchema>;

export const explorerPreviewResultSchema = z.object({
  path: z.string(),
  name: z.string(),
  size: z.number().nonnegative(),
  mimeType: z.string(),
  previewKind: z.enum(["text", "image", "hex", "unsupported"]),
  text: z.string().optional(),
  lineCount: z.number().int().optional(),
  truncated: z.boolean().optional(),
  base64: z.string().optional(),
  hexLines: z.array(z.string()).optional(),
  warning: z.string().optional(),
});
export type ExplorerPreviewResult = z.infer<typeof explorerPreviewResultSchema>;

export const hostBrowseEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(["file", "directory"]),
  size: z.number().nonnegative(),
});
export type HostBrowseEntry = z.infer<typeof hostBrowseEntrySchema>;

export const hostBrowseResultSchema = z.object({
  path: z.string(),
  parent: z.string().optional(),
  homePath: z.string(),
  entries: z.array(hostBrowseEntrySchema),
});
export type HostBrowseResult = z.infer<typeof hostBrowseResultSchema>;

// ---- Mirror & Scrcpy ----

export const mirrorActionCommandSchema = z.enum([
  "back",
  "home",
  "recents",
  "power",
  "volume_up",
  "volume_down",
  "rotate",
  "expand_notifications",
  "collapse_panels",
  "wake",
]);
export type MirrorActionCommand = z.infer<typeof mirrorActionCommandSchema>;

export const mirrorInputEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("touch"),
    action: z.enum(["down", "move", "up"]),
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
    pointerId: z.number().int().optional(),
  }),
  z.object({
    type: z.literal("tap"),
    x: z.number(),
    y: z.number(),
  }),
  z.object({
    type: z.literal("swipe"),
    x1: z.number(),
    y1: z.number(),
    x2: z.number(),
    y2: z.number(),
    durationMs: z.number().int().min(30).max(5000).optional(),
  }),
  z.object({
    type: z.literal("scroll"),
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
    hScroll: z.number(),
    vScroll: z.number(),
  }),
  z.object({
    type: z.literal("key"),
    action: z.enum(["down", "up", "press"]).default("press"),
    keycode: z.number().int().min(0).max(512),
    metaState: z.number().int().min(0).default(0),
  }),
  z.object({
    type: z.literal("text"),
    text: z.string().min(1).max(1024),
  }),
  z.object({
    type: z.literal("clipboard"),
    text: z.string().max(65536),
    paste: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("action"),
    command: mirrorActionCommandSchema,
  }),
]);
export type MirrorInputEvent = z.infer<typeof mirrorInputEventSchema>;

// ---- RPC & Subscription Contracts ----

// Registered in server/settings.ts so Settings screen can probe tools even when feature is disabled.
export const probeToolsRpc = rpc(
  "probe-tools",
  z.object({
    adbPath: z.string().optional(),
    scrcpyPath: z.string().optional(),
    scrcpyServerPath: z.string().optional(),
  }),
  toolProbeResultSchema,
);

// Business RPCs (registered in server/rpc.ts, guarded by activation).
export const listDevicesRpc = rpc("list-devices", z.object({}), deviceListResultSchema);

export const connectWirelessRpc = rpc(
  "connect-wireless",
  z.object({ address: z.string().min(1).max(128) }),
  z.object({ ok: z.boolean(), message: z.string() }),
);

export const disconnectWirelessRpc = rpc(
  "disconnect-wireless",
  z.object({ address: z.string().min(1).max(128) }),
  z.object({ ok: z.boolean(), message: z.string() }),
);

export const launchEmulatorRpc = rpc(
  "launch-emulator",
  z.object({ avdName: z.string().min(1).max(128) }),
  z.object({ launched: z.boolean(), pid: z.number().int().optional(), message: z.string() }),
);

export const getStateRpc = rpc("get-state", z.object({}), workbenchStateSchema);

export const updateStateRpc = rpc(
  "update-state",
  z.object({
    lastDeviceSerial: z.string().nullable().optional(),
    logcatStyle: logcatStyleSchema.optional(),
    logcatPresets: z.array(logcatPresetSchema).max(MAX_LOGCAT_PRESETS).optional(),
    explorerShowHidden: z.boolean().optional(),
    explorerBookmarks: z.array(z.string()).max(16).optional(),
    mirrorDocked: z.boolean().optional(),
  }),
  workbenchStateSchema,
);

// Logcat
export const logcatSubscription = sub(
  "logcat",
  z.object({
    serial: z.string().min(1).max(128),
    buffers: z.array(logcatBufferSchema).min(1).max(5).optional(),
    sinceTail: z.number().int().min(0).max(5000).optional(),
  }),
  logcatEventSchema,
);

export const clearLogcatRpc = rpc(
  "clear-logcat",
  z.object({
    serial: z.string().min(1).max(128),
    buffers: z.array(logcatBufferSchema).optional(),
  }),
  z.object({ ok: z.boolean() }),
);

export const listProcessesRpc = rpc(
  "list-processes",
  z.object({ serial: z.string().min(1).max(128) }),
  z.object({ processes: z.array(deviceProcessSchema) }),
);

// Device File Explorer
export const explorerListRpc = rpc(
  "explorer-list",
  z.object({
    serial: z.string().min(1).max(128),
    path: z.string().min(1).max(1024),
    runAsPackage: z.string().optional(),
    showHidden: z.boolean().optional(),
  }),
  explorerListResultSchema,
);

export const explorerListDebuggableRpc = rpc(
  "explorer-list-debuggable",
  z.object({ serial: z.string().min(1).max(128) }),
  z.object({ packages: z.array(z.string()) }),
);

export const explorerPreviewRpc = rpc(
  "explorer-preview",
  z.object({
    serial: z.string().min(1).max(128),
    path: z.string().min(1).max(1024),
    runAsPackage: z.string().optional(),
  }),
  explorerPreviewResultSchema,
);

export const explorerUploadBytesRpc = rpc(
  "explorer-upload-bytes",
  z.object({
    serial: z.string().min(1).max(128),
    remoteDir: z.string().min(1).max(1024),
    fileName: z.string().min(1).max(255),
    base64: z.string(),
    runAsPackage: z.string().optional(),
  }),
  z.object({ remotePath: z.string(), size: z.number().nonnegative() }),
);

export const explorerUploadFromHostRpc = rpc(
  "explorer-upload-host",
  z.object({
    serial: z.string().min(1).max(128),
    remoteDir: z.string().min(1).max(1024),
    hostPath: z.string().min(1).max(2048),
    runAsPackage: z.string().optional(),
  }),
  z.object({ remotePath: z.string(), size: z.number().nonnegative() }),
);

export const explorerDownloadBytesRpc = rpc(
  "explorer-download-bytes",
  z.object({
    serial: z.string().min(1).max(128),
    remotePath: z.string().min(1).max(1024),
    runAsPackage: z.string().optional(),
  }),
  z.object({
    fileName: z.string(),
    mimeType: z.string(),
    size: z.number().nonnegative(),
    base64: z.string(),
  }),
);

export const explorerDownloadToHostRpc = rpc(
  "explorer-download-host",
  z.object({
    serial: z.string().min(1).max(128),
    remotePath: z.string().min(1).max(1024),
    hostDir: z.string().min(1).max(2048),
    fileName: z.string().min(1).max(255).optional(),
    runAsPackage: z.string().optional(),
  }),
  z.object({ hostPath: z.string(), size: z.number().nonnegative() }),
);

export const explorerMkdirRpc = rpc(
  "explorer-mkdir",
  z.object({
    serial: z.string().min(1).max(128),
    parentDir: z.string().min(1).max(1024),
    name: z.string().min(1).max(255),
    runAsPackage: z.string().optional(),
  }),
  z.object({ path: z.string() }),
);

export const explorerRenameRpc = rpc(
  "explorer-rename",
  z.object({
    serial: z.string().min(1).max(128),
    fromPath: z.string().min(1).max(1024),
    toPath: z.string().min(1).max(1024),
    runAsPackage: z.string().optional(),
  }),
  z.object({ path: z.string() }),
);

export const explorerDeleteRpc = rpc(
  "explorer-delete",
  z.object({
    serial: z.string().min(1).max(128),
    paths: z.array(z.string().min(1).max(1024)).min(1).max(64),
    runAsPackage: z.string().optional(),
  }),
  z.object({ deleted: z.array(z.string()) }),
);

export const hostBrowseRpc = rpc(
  "host-browse",
  z.object({ path: z.string().max(2048).optional() }),
  hostBrowseResultSchema,
);

// Mirror & Scrcpy
export const mirrorSubscription = sub(
  "mirror",
  z.object({
    serial: z.string().min(1).max(128),
    engine: mirrorEngineSchema.optional(),
    maxSize: z.number().int().min(0).max(4096).optional(),
    maxFps: z.number().int().min(5).max(120).optional(),
    bitRateMbps: z.number().int().min(1).max(32).optional(),
  }),
  z.instanceof(Uint8Array),
);

export const mirrorInputRpc = rpc(
  "mirror-input",
  z.object({
    serial: z.string().min(1).max(128),
    event: mirrorInputEventSchema,
  }),
  z.object({ ok: z.boolean(), mode: z.enum(["scrcpy", "adb"]) }),
);

export const screenshotRpc = rpc(
  "screenshot",
  z.object({ serial: z.string().min(1).max(128) }),
  z.object({
    fileName: z.string(),
    base64: z.string(),
  }),
);

export const launchExternalScrcpyRpc = rpc(
  "launch-scrcpy",
  z.object({
    serial: z.string().min(1).max(128),
    extraArgs: z.string().max(1024).optional(),
  }),
  z.object({
    launched: z.boolean(),
    pid: z.number().int().optional(),
    command: z.string(),
  }),
);
