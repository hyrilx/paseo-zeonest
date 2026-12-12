import type {
  DeviceListResult,
  DeviceProcess,
  ExplorerListResult,
  ExplorerPreviewResult,
  HostBrowseResult,
  LogcatBuffer,
  LogcatStreamEvent,
  MirrorInputEvent,
  ToolProbeResult,
  WorkbenchState,
} from "../shared/contracts";
import type { AndroidWorkbenchPreferences, MirrorEnginePreference } from "../shared/settings";
import {
  connectWirelessDevice,
  disconnectWirelessDevice,
  launchAndroidEmulator,
  listAndroidDevices,
  listDeviceProcesses,
} from "./devices";
import {
  browseHostDirectory,
  deleteRemotePaths,
  downloadBytesFromDevice,
  downloadDeviceFileToHost,
  listDebuggablePackages,
  listRemoteDirectory,
  mkdirRemote,
  previewRemoteFile,
  renameRemote,
  uploadBytesToDevice,
  uploadHostFileToDevice,
} from "./explorer";
import { clearDeviceLogcat, LogcatStreamController } from "./logcat";
import { launchExternalScrcpy, MirrorSessionManager, takeDeviceScreenshot } from "./mirror";
import { readCurrentPreferences } from "./settings";
import { WorkbenchStateStore, type WorkbenchStatePatch } from "./state-store";
import { probeTools } from "./tools";

export interface AndroidWorkbenchServiceOptions {
  env?: NodeJS.ProcessEnv;
  stateFilePath?: string;
  readPreferences?: () => Promise<AndroidWorkbenchPreferences>;
}

export class AndroidWorkbenchService {
  readonly stateStore: WorkbenchStateStore;
  readonly mirrorManager = new MirrorSessionManager();
  private readonly env: NodeJS.ProcessEnv;
  private readonly getPreferences: () => Promise<AndroidWorkbenchPreferences>;
  private readonly activeLogcats = new Set<LogcatStreamController>();
  private readonly activeSubscriptions = new Set<() => void>();
  private closed = false;

  constructor(options: AndroidWorkbenchServiceOptions = {}) {
    this.env = options.env ?? process.env;
    this.stateStore = new WorkbenchStateStore(options.stateFilePath, this.env);
    this.getPreferences = options.readPreferences ?? readCurrentPreferences;
  }

  isClosed(): boolean {
    return this.closed;
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error("工作台：Android 服务已停止。");
    }
  }

  private async resolveTools(): Promise<{ tools: ToolProbeResult; prefs: AndroidWorkbenchPreferences; sdkEnv: NodeJS.ProcessEnv }> {
    this.assertOpen();
    const prefs = await this.getPreferences();
    this.assertOpen();
    const tools = await probeTools(this.env, {
      adbPath: prefs.adbPath,
      scrcpyPath: prefs.scrcpyPath,
      scrcpyServerPath: prefs.scrcpyServerPath,
    });
    this.assertOpen();
    const sdkEnv = tools.sdkRoot
      ? { ...this.env, ANDROID_HOME: tools.sdkRoot, ANDROID_SDK_ROOT: tools.sdkRoot }
      : this.env;
    return { tools, prefs, sdkEnv };
  }

  private async requireAdb(): Promise<{ adbPath: string; tools: ToolProbeResult; prefs: AndroidWorkbenchPreferences; sdkEnv: NodeJS.ProcessEnv }> {
    const resolved = await this.resolveTools();
    if (!resolved.tools.adb) {
      throw new Error(resolved.tools.issues[0] || "未检测到 adb，请安装 Android Platform-Tools 或在配置页设置 adb 路径。");
    }
    return { ...resolved, adbPath: resolved.tools.adb.path };
  }

  async listDevices(): Promise<DeviceListResult> {
    const { tools, sdkEnv } = await this.resolveTools();
    return listAndroidDevices(tools, sdkEnv);
  }

  async connectWireless(address: string): Promise<{ ok: boolean; message: string }> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return connectWirelessDevice(adbPath, address, sdkEnv);
  }

  async disconnectWireless(address: string): Promise<{ ok: boolean; message: string }> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return disconnectWirelessDevice(adbPath, address, sdkEnv);
  }

  async launchEmulator(avdName: string): Promise<{ launched: boolean; pid?: number; message: string }> {
    const { tools, sdkEnv } = await this.resolveTools();
    if (!tools.emulator) {
      throw new Error("未检测到 Android Emulator，请安装 Android SDK Emulator 组件。");
    }
    return launchAndroidEmulator(tools.emulator.path, avdName, sdkEnv);
  }

  async getState(): Promise<WorkbenchState> {
    this.assertOpen();
    return this.stateStore.read();
  }

  async updateState(patch: WorkbenchStatePatch): Promise<WorkbenchState> {
    this.assertOpen();
    return this.stateStore.update(patch);
  }

  async listProcesses(serial: string): Promise<DeviceProcess[]> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return listDeviceProcesses(adbPath, serial, sdkEnv);
  }

  async clearLogcat(serial: string, buffers?: LogcatBuffer[]): Promise<void> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    await clearDeviceLogcat(adbPath, serial, buffers, sdkEnv);
  }

  async startLogcatStream(
    input: { serial: string; buffers?: LogcatBuffer[]; sinceTail?: number },
    handlers: { onEvent: (ev: LogcatStreamEvent) => void; onClose: (err?: Error) => void },
  ): Promise<() => void> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    const controller = new LogcatStreamController({
      adbPath,
      serial: input.serial,
      buffers: input.buffers,
      sinceTail: input.sinceTail,
      env: sdkEnv,
      onEvent: handlers.onEvent,
      onClose: (err) => {
        this.activeLogcats.delete(controller);
        handlers.onClose(err);
      },
    });
    this.activeLogcats.add(controller);
    const cleanup = () => {
      this.activeLogcats.delete(controller);
      this.activeSubscriptions.delete(cleanup);
      controller.stop();
    };
    this.activeSubscriptions.add(cleanup);
    controller.start();
    return cleanup;
  }

  // ---- Device Explorer ----

  async listDirectory(input: {
    serial: string;
    path: string;
    runAsPackage?: string;
    showHidden?: boolean;
  }): Promise<ExplorerListResult> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return listRemoteDirectory(adbPath, input.serial, input.path, {
      runAsPackage: input.runAsPackage,
      showHidden: input.showHidden,
      env: sdkEnv,
    });
  }

  async listDebuggable(serial: string): Promise<string[]> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return listDebuggablePackages(adbPath, serial, sdkEnv);
  }

  async previewFile(input: {
    serial: string;
    path: string;
    runAsPackage?: string;
  }): Promise<ExplorerPreviewResult> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return previewRemoteFile(adbPath, input.serial, input.path, {
      runAsPackage: input.runAsPackage,
      env: sdkEnv,
    });
  }

  async uploadBytes(input: {
    serial: string;
    remoteDir: string;
    fileName: string;
    base64: string;
    runAsPackage?: string;
  }): Promise<{ remotePath: string; size: number }> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    const raw = Buffer.from(input.base64, "base64");
    return uploadBytesToDevice(
      adbPath,
      input.serial,
      input.remoteDir,
      input.fileName,
      new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      {
        runAsPackage: input.runAsPackage,
        env: sdkEnv,
      },
    );
  }

  async uploadFromHost(input: {
    serial: string;
    remoteDir: string;
    hostPath: string;
    runAsPackage?: string;
  }): Promise<{ remotePath: string; size: number }> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return uploadHostFileToDevice(adbPath, input.serial, input.remoteDir, input.hostPath, {
      runAsPackage: input.runAsPackage,
      env: sdkEnv,
    });
  }

  async downloadBytes(input: {
    serial: string;
    remotePath: string;
    runAsPackage?: string;
  }): Promise<{ fileName: string; mimeType: string; size: number; base64: string }> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    const res = await downloadBytesFromDevice(adbPath, input.serial, input.remotePath, {
      runAsPackage: input.runAsPackage,
      env: sdkEnv,
    });
    return {
      fileName: res.fileName,
      mimeType: res.mimeType,
      size: res.size,
      base64: Buffer.from(res.bytes.buffer, res.bytes.byteOffset, res.bytes.byteLength).toString("base64"),
    };
  }

  async downloadToHost(input: {
    serial: string;
    remotePath: string;
    hostDir: string;
    fileName?: string;
    runAsPackage?: string;
  }): Promise<{ hostPath: string; size: number }> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return downloadDeviceFileToHost(adbPath, input.serial, input.remotePath, input.hostDir, {
      fileName: input.fileName,
      runAsPackage: input.runAsPackage,
      env: sdkEnv,
    });
  }

  async mkdir(input: {
    serial: string;
    parentDir: string;
    name: string;
    runAsPackage?: string;
  }): Promise<{ path: string }> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return mkdirRemote(adbPath, input.serial, input.parentDir, input.name, {
      runAsPackage: input.runAsPackage,
      env: sdkEnv,
    });
  }

  async rename(input: {
    serial: string;
    fromPath: string;
    toPath: string;
    runAsPackage?: string;
  }): Promise<{ path: string }> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return renameRemote(adbPath, input.serial, input.fromPath, input.toPath, {
      runAsPackage: input.runAsPackage,
      env: sdkEnv,
    });
  }

  async deletePaths(input: {
    serial: string;
    paths: string[];
    runAsPackage?: string;
  }): Promise<{ deleted: string[] }> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return deleteRemotePaths(adbPath, input.serial, input.paths, {
      runAsPackage: input.runAsPackage,
      env: sdkEnv,
    });
  }

  async browseHost(path?: string): Promise<HostBrowseResult> {
    this.assertOpen();
    return browseHostDirectory(path, this.env);
  }

  // ---- Mirror & Scrcpy ----

  async startMirrorStream(
    input: {
      serial: string;
      engine?: MirrorEnginePreference;
      maxSize?: number;
      maxFps?: number;
      bitRateMbps?: number;
    },
    handlers: { onFrame: (frame: Uint8Array) => void; onClose: (err?: Error) => void },
  ): Promise<() => void> {
    const { tools, prefs, sdkEnv } = await this.requireAdb();
    const stopSession = this.mirrorManager.startSession({
      tools,
      serial: input.serial,
      engine: input.engine ?? prefs.defaultMirrorEngine,
      maxSize: input.maxSize ?? prefs.mirrorMaxSize,
      maxFps: input.maxFps ?? prefs.mirrorMaxFps,
      bitRateMbps: input.bitRateMbps ?? prefs.mirrorBitRateMbps,
      env: sdkEnv,
      onFrame: handlers.onFrame,
      onClose: (err) => {
        this.activeSubscriptions.delete(cleanup);
        handlers.onClose(err);
      },
    });
    const cleanup = () => {
      this.activeSubscriptions.delete(cleanup);
      stopSession();
    };
    this.activeSubscriptions.add(cleanup);
    return cleanup;
  }

  async sendMirrorInput(
    serial: string,
    event: MirrorInputEvent,
  ): Promise<{ ok: boolean; mode: "scrcpy" | "adb" }> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    return this.mirrorManager.sendInput(adbPath, serial, event, sdkEnv);
  }

  async takeScreenshot(serial: string): Promise<{ fileName: string; base64: string }> {
    const { adbPath, sdkEnv } = await this.requireAdb();
    const res = await takeDeviceScreenshot(adbPath, serial, sdkEnv);
    return {
      fileName: res.fileName,
      base64: Buffer.from(res.bytes.buffer, res.bytes.byteOffset, res.bytes.byteLength).toString("base64"),
    };
  }

  async launchScrcpy(
    serial: string,
    extraArgs?: string,
  ): Promise<{ launched: boolean; pid?: number; command: string }> {
    const { tools, prefs, sdkEnv } = await this.resolveTools();
    if (!tools.scrcpy) {
      throw new Error("未检测到宿主 scrcpy，请先安装（如 brew install scrcpy）或在功能配置页指定 scrcpy 路径。");
    }
    const envWithAdb = tools.adb ? { ...sdkEnv, ADB: tools.adb.path } : sdkEnv;
    return launchExternalScrcpy(tools.scrcpy.path, serial, extraArgs ?? prefs.scrcpyExtraArgs, envWithAdb);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const stop of [...this.activeSubscriptions]) {
      try {
        stop();
      } catch {
        // ignore
      }
    }
    this.activeSubscriptions.clear();
    for (const logcat of [...this.activeLogcats]) {
      try {
        logcat.stop();
      } catch {
        // ignore
      }
    }
    this.activeLogcats.clear();
    this.mirrorManager.stopAll();
  }
}
