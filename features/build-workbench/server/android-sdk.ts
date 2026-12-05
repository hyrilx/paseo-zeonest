import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { AndroidDevice, AndroidDeviceSnapshot } from "../shared/contracts";
import { directories, executable } from "./mise";
import { at, readText } from "./paths";
import type { Invocation } from "./process";

export type AndroidSdkInfo = {
  root: string;
  adbPath?: string;
  emulatorPath?: string;
  platforms: string[];
  buildTools: string[];
};

const VALID_SERIAL = /^[A-Za-z0-9.:_-]{1,128}$/u;
const VALID_AVD = /^[\w.-]{1,128}$/u;
const VALID_APP_ID = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/u;
const VALID_ACTIVITY = /^[A-Za-z0-9_.$]{1,256}$/u;

function parseLocalPropertiesSdkDir(root: string, project: string): string | undefined {
  const text = readText(root, at(project, "local.properties"), 64 * 1024);
  if (!text) return undefined;
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const match = /^sdk\.dir\s*[=:]\s*(.+)$/u.exec(line);
    if (!match?.[1]) continue;
    const unescaped = match[1].trim().replace(/\\([:\\= ])/gu, "$1").replace(/\\\\/gu, "\\");
    if (isAbsolute(unescaped)) return unescaped;
  }
  return undefined;
}

function isDir(path: string): boolean {
  try { return statSync(path).isDirectory(); }
  catch { return false; }
}

export function detectAndroidSdk(env: NodeJS.ProcessEnv, root?: string, project?: string): AndroidSdkInfo | undefined {
  const home = env.HOME || homedir();
  const fromLocal = root && project ? parseLocalPropertiesSdkDir(root, project) : undefined;
  const candidates = [
    fromLocal,
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    process.platform === "darwin" ? join(home, "Library", "Android", "sdk") : undefined,
    join(home, "Android", "Sdk"),
    join(home, "android-sdk"),
  ].filter((p): p is string => !!p && isAbsolute(p));

  for (const sdkRoot of new Set(candidates)) {
    if (!isDir(sdkRoot)) continue;
    const adbCandidate = join(sdkRoot, "platform-tools", "adb");
    const emulatorCandidate = join(sdkRoot, "emulator", "emulator");
    const adbPath = executable(adbCandidate) ? adbCandidate : undefined;
    const emulatorPath = executable(emulatorCandidate) ? emulatorCandidate : undefined;
    const platforms = directories(join(sdkRoot, "platforms"), 32)
      .map((dir) => dir.split("/").at(-1)!)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const buildTools = directories(join(sdkRoot, "build-tools"), 32)
      .map((dir) => dir.split("/").at(-1)!)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    if (adbPath || platforms.length || buildTools.length) {
      return { root: sdkRoot, adbPath, emulatorPath, platforms, buildTools };
    }
  }
  return undefined;
}

function runShortCommand(bin: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 5000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = spawn(bin, args, { cwd: tmpdir(), env, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { child.kill("SIGTERM"); } catch { /* Ignore */ }
        resolve({ code: null, stdout, stderr: stderr || "命令超时" });
      }
    }, timeoutMs);
    child.stdout.on("data", (buf: Buffer) => { if (stdout.length < 64 * 1024) stdout += buf.toString("utf8"); });
    child.stderr.on("data", (buf: Buffer) => { if (stderr.length < 64 * 1024) stderr += buf.toString("utf8"); });
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: err.message });
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

export function parseAdbDevicesOutput(stdout: string): AndroidDevice[] {
  const devices: AndroidDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/u);
    const serial = parts[0];
    const rawState = parts[1];
    if (!serial || !rawState || !VALID_SERIAL.test(serial)) continue;
    const state: AndroidDevice["state"] = rawState === "device" || rawState === "offline" || rawState === "unauthorized" || rawState === "bootloader"
      ? rawState
      : "unknown";
    let model: string | undefined;
    let product: string | undefined;
    for (const token of parts.slice(2)) {
      if (token.startsWith("model:")) model = token.slice(6).replaceAll("_", " ");
      else if (token.startsWith("product:")) product = token.slice(8);
    }
    devices.push({
      serial,
      state,
      model,
      product,
      isEmulator: serial.startsWith("emulator-"),
    });
  }
  return devices;
}

export async function listAndroidDevices(env: NodeJS.ProcessEnv, root?: string, project?: string): Promise<AndroidDeviceSnapshot> {
  const sdk = detectAndroidSdk(env, root, project);
  const issues: string[] = [];
  if (!sdk) {
    const defaultSdkHint = process.platform === "darwin" ? "~/Library/Android/sdk" : "~/Android/Sdk";
    return {
      devices: [],
      avds: [],
      issues: [`未检测到 Android SDK（请设置 ANDROID_HOME、配置 local.properties 或安装至 ${defaultSdkHint}）`],
    };
  }
  const sdkEnv = { ...env, ANDROID_HOME: sdk.root, ANDROID_SDK_ROOT: sdk.root };
  let devices: AndroidDevice[] = [];
  if (sdk.adbPath) {
    const res = await runShortCommand(sdk.adbPath, ["devices", "-l"], sdkEnv, 5000);
    if (res.code === 0) {
      devices = parseAdbDevicesOutput(res.stdout);
      // Best-effort AVD name lookup for running emulators
      await Promise.all(devices.filter((d) => d.isEmulator && d.state === "device").map(async (d) => {
        const avd = await runShortCommand(sdk.adbPath!, ["-s", d.serial, "emu", "avd", "name"], sdkEnv, 1500);
        if (avd.code === 0) {
          const name = avd.stdout.split(/\r?\n/u).map((l) => l.trim()).find((l) => l && l !== "OK");
          if (name) d.avdName = name;
        }
      }));
    } else {
      issues.push(`adb devices 失败：${res.stderr.trim() || "退出码 " + String(res.code)}`);
    }
  } else {
    issues.push("Android SDK 缺少 platform-tools/adb");
  }

  let avds: string[] = [];
  if (sdk.emulatorPath) {
    const res = await runShortCommand(sdk.emulatorPath, ["-list-avds"], sdkEnv, 4000);
    if (res.code === 0) {
      avds = res.stdout.split(/\r?\n/u).map((l) => l.trim()).filter((l) => VALID_AVD.test(l));
    }
  }

  return {
    sdkRoot: sdk.root,
    adbPath: sdk.adbPath,
    emulatorPath: sdk.emulatorPath,
    devices,
    avds,
    issues,
  };
}

export async function launchAndroidEmulator(avd: string, env: NodeJS.ProcessEnv, root?: string, project?: string): Promise<{ started: boolean; message: string }> {
  if (!VALID_AVD.test(avd)) throw new Error("无效的 AVD 名称");
  const snapshot = await listAndroidDevices(env, root, project);
  if (!snapshot.emulatorPath) throw new Error("未找到 Android Emulator 可执行文件");
  if (!snapshot.avds.includes(avd)) throw new Error(`未找到名为 ${avd} 的 AVD`);
  const already = snapshot.devices.find((d) => d.avdName === avd && d.state === "device");
  if (already) return { started: false, message: `模拟器 ${avd} 已在运行（${already.serial}）` };
  const sdkEnv = { ...env, ANDROID_HOME: snapshot.sdkRoot, ANDROID_SDK_ROOT: snapshot.sdkRoot };
  const child = spawn(snapshot.emulatorPath, ["-avd", avd], {
    cwd: tmpdir(),
    env: sdkEnv,
    detached: true,
    shell: false,
    stdio: "ignore",
  });
  child.unref();
  return { started: true, message: `正在启动模拟器 ${avd}，就绪后点击「刷新设备」即可选择` };
}

export async function stopAndroidApp(
  deviceSerial: string,
  applicationId: string,
  env: NodeJS.ProcessEnv,
  root?: string,
  project?: string,
): Promise<{ stopped: boolean; message: string }> {
  if (!VALID_SERIAL.test(deviceSerial)) throw new Error("无效的设备序列号");
  if (!VALID_APP_ID.test(applicationId)) throw new Error("无效的 Android 应用包名");
  const sdk = detectAndroidSdk(env, root, project);
  if (!sdk?.adbPath) throw new Error("未找到 adb 可执行文件");
  const sdkEnv = { ...env, ANDROID_HOME: sdk.root, ANDROID_SDK_ROOT: sdk.root };
  const res = await runShortCommand(sdk.adbPath, ["-s", deviceSerial, "shell", "am", "force-stop", applicationId], sdkEnv, 5000);
  if (res.code !== 0) throw new Error(`停止应用失败：${res.stderr.trim() || "退出码 " + String(res.code)}`);
  return { stopped: true, message: `已在 ${deviceSerial} 停止 ${applicationId}` };
}

export function assertValidDeviceSerial(serial: string) {
  if (!VALID_SERIAL.test(serial)) throw new Error("无效的 Android 设备序列号");
}

export function androidInstallInvocations(input: {
  adbPath: string;
  sdkRoot: string;
  cwd: string;
  deviceSerial: string;
  apkPath: string;
  applicationId?: string;
  launcherActivity?: string;
  launchApp: boolean;
  env: NodeJS.ProcessEnv;
}): Invocation[] {
  assertValidDeviceSerial(input.deviceSerial);
  const sdkEnv = { ...input.env, ANDROID_HOME: input.sdkRoot, ANDROID_SDK_ROOT: input.sdkRoot };
  const steps: Invocation[] = [
    {
      executable: input.adbPath,
      args: ["-s", input.deviceSerial, "install", "-r", "-t", input.apkPath],
      cwd: input.cwd,
      env: sdkEnv,
    },
  ];
  if (input.launchApp && input.applicationId && VALID_APP_ID.test(input.applicationId)) {
    const activity = input.launcherActivity && VALID_ACTIVITY.test(input.launcherActivity)
      ? (input.launcherActivity.startsWith(".") ? `${input.applicationId}${input.launcherActivity}` : input.launcherActivity)
      : undefined;
    if (activity) {
      steps.push({
        executable: input.adbPath,
        args: ["-s", input.deviceSerial, "shell", "am", "start", "-n", `${input.applicationId}/${activity}`],
        cwd: input.cwd,
        env: sdkEnv,
      });
    } else {
      steps.push({
        executable: input.adbPath,
        args: ["-s", input.deviceSerial, "shell", "monkey", "-p", input.applicationId, "-c", "android.intent.category.LAUNCHER", "1"],
        cwd: input.cwd,
        env: sdkEnv,
      });
    }
  }
  return steps;
}
