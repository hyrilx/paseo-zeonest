import { spawnProcess } from "@getpaseo/plugin/server";
import {
  VALID_AVD_NAME_RE,
  VALID_DEVICE_SERIAL_RE,
  type AndroidDevice,
  type DeviceListResult,
  type DeviceProcess,
  type ToolProbeResult,
} from "../shared/contracts";
import {
  assertPosixHost,
  assertValidAvd,
  assertValidSerial,
  assertValidWirelessAddress,
  runCommand,
} from "./tools";

const WIRELESS_SERIAL_RE = /^[^:]+:\d{1,5}$/u;

export function parseAdbDevicesOutput(stdout: string): AndroidDevice[] {
  const devices: AndroidDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/u);
    const serial = parts[0];
    const rawState = parts[1];
    if (!serial || !rawState || !VALID_DEVICE_SERIAL_RE.test(serial)) continue;
    const state: AndroidDevice["state"] =
      rawState === "device" ||
      rawState === "offline" ||
      rawState === "unauthorized" ||
      rawState === "bootloader" ||
      rawState === "recovery"
        ? rawState
        : "unknown";
    let model: string | undefined;
    let product: string | undefined;
    let deviceName: string | undefined;
    let transportId: string | undefined;
    for (const token of parts.slice(2)) {
      if (token.startsWith("model:")) model = token.slice(6).replaceAll("_", " ");
      else if (token.startsWith("product:")) product = token.slice(8);
      else if (token.startsWith("device:")) deviceName = token.slice(7);
      else if (token.startsWith("transport_id:")) transportId = token.slice(13);
    }
    devices.push({
      serial,
      state,
      model,
      product,
      deviceName,
      transportId,
      isEmulator: serial.startsWith("emulator-"),
      isWireless: WIRELESS_SERIAL_RE.test(serial) || serial.includes("_adb-tls-connect._tcp"),
    });
  }
  return devices;
}

export function parseResolution(wmSizeOut: string): string | undefined {
  const override = /Override size:\s*(\d+x\d+)/iu.exec(wmSizeOut);
  if (override?.[1]) return override[1];
  const physical = /Physical size:\s*(\d+x\d+)/iu.exec(wmSizeOut);
  return physical?.[1];
}

export function parseBatteryLevel(dumpsysOut: string): number | undefined {
  const match = /\blevel:\s*(\d{1,3})\b/iu.exec(dumpsysOut);
  if (!match?.[1]) return undefined;
  const val = Number.parseInt(match[1], 10);
  return Number.isFinite(val) && val >= 0 && val <= 100 ? val : undefined;
}

export function parseProcessList(stdout: string): DeviceProcess[] {
  const processes: DeviceProcess[] = [];
  const seen = new Set<number>();
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || /^PID\b/iu.test(line) || /^USER\b/iu.test(line)) continue;
    const parts = line.split(/\s+/u);
    if (parts.length < 2) continue;
    // Format 1: `PID USER NAME` (from `ps -A -o PID,USER,NAME`)
    const firstNum = Number.parseInt(parts[0] ?? "", 10);
    if (Number.isFinite(firstNum) && firstNum > 0 && parts.length >= 3) {
      const name = parts.slice(2).join(" ");
      if (name && !seen.has(firstNum)) {
        seen.add(firstNum);
        processes.push({ pid: firstNum, uid: parts[1], name });
      }
      continue;
    }
    // Format 2: `USER PID ... NAME` (fallback `ps`)
    const secondNum = Number.parseInt(parts[1] ?? "", 10);
    if (Number.isFinite(secondNum) && secondNum > 0 && parts.length >= 3) {
      const name = parts[parts.length - 1] ?? "";
      if (name && !seen.has(secondNum)) {
        seen.add(secondNum);
        processes.push({ pid: secondNum, uid: parts[0], name });
      }
    }
  }
  return processes;
}

async function enrichOnlineDevice(
  adbPath: string,
  device: AndroidDevice,
  env: NodeJS.ProcessEnv,
): Promise<AndroidDevice> {
  if (device.state !== "device") return device;

  // Single shell call fetches release, sdk, abi, resolution, and battery level cleanly.
  const propScript = [
    "getprop ro.build.version.release",
    "echo ---SEP---",
    "getprop ro.build.version.sdk",
    "echo ---SEP---",
    "getprop ro.product.cpu.abi",
    "echo ---SEP---",
    "wm size 2>/dev/null || true",
    "echo ---SEP---",
    "dumpsys battery 2>/dev/null | grep -m1 level || true",
  ].join("; ");

  const [propsRes, avdRes] = await Promise.all([
    runCommand(adbPath, ["-s", device.serial, "shell", propScript], { env, timeoutMs: 3500 }),
    device.isEmulator
      ? runCommand(adbPath, ["-s", device.serial, "emu", "avd", "name"], { env, timeoutMs: 2000 })
      : Promise.resolve(null),
  ]);

  const enriched: AndroidDevice = { ...device };
  if (propsRes.code === 0) {
    const sections = propsRes.stdout.split("---SEP---").map((s) => s.trim());
    if (sections[0]) enriched.androidVersion = sections[0];
    if (sections[1]) enriched.apiLevel = sections[1];
    if (sections[2]) enriched.abi = sections[2];
    if (sections[3]) enriched.resolution = parseResolution(sections[3]);
    if (sections[4]) enriched.batteryLevel = parseBatteryLevel(sections[4]);
  }
  if (avdRes && avdRes.code === 0) {
    const avdName = avdRes.stdout
      .split(/\r?\n/u)
      .map((l) => l.trim())
      .find((l) => l && l !== "OK");
    if (avdName) enriched.avdName = avdName;
  }
  return enriched;
}

export async function listAndroidDevices(
  tools: ToolProbeResult,
  env: NodeJS.ProcessEnv = process.env,
): Promise<DeviceListResult> {
  assertPosixHost();
  const issues = [...tools.issues];
  const sdkEnv = tools.sdkRoot
    ? { ...env, ANDROID_HOME: tools.sdkRoot, ANDROID_SDK_ROOT: tools.sdkRoot }
    : env;

  let devices: AndroidDevice[] = [];
  if (tools.adb) {
    const res = await runCommand(tools.adb.path, ["devices", "-l"], { env: sdkEnv, timeoutMs: 6000 });
    if (res.code === 0) {
      const rawDevices = parseAdbDevicesOutput(res.stdout);
      devices = await Promise.all(rawDevices.map((d) => enrichOnlineDevice(tools.adb!.path, d, sdkEnv)));
    } else {
      issues.push(`adb devices 执行失败：${res.stderr.trim() || `退出码 ${String(res.code)}`}`);
    }
  }

  let avds: string[] = [];
  if (tools.emulator) {
    const res = await runCommand(tools.emulator.path, ["-list-avds"], { env: sdkEnv, timeoutMs: 4000 });
    if (res.code === 0) {
      avds = res.stdout
        .split(/\r?\n/u)
        .map((l) => l.trim())
        .filter((l) => VALID_AVD_NAME_RE.test(l));
    }
  }

  return { tools, devices, avds, issues };
}

export async function listDeviceProcesses(
  adbPath: string,
  serial: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<DeviceProcess[]> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  let res = await runCommand(adbPath, ["-s", cleanSerial, "shell", "ps -A -o PID,USER,NAME"], {
    env,
    timeoutMs: 5000,
    maxStdoutBytes: 1024 * 1024,
  });
  if (res.code !== 0 || !res.stdout.trim()) {
    res = await runCommand(adbPath, ["-s", cleanSerial, "shell", "ps"], {
      env,
      timeoutMs: 5000,
      maxStdoutBytes: 1024 * 1024,
    });
  }
  if (res.code !== 0) return [];
  return parseProcessList(res.stdout);
}

export async function connectWirelessDevice(
  adbPath: string,
  address: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: boolean; message: string }> {
  assertPosixHost();
  const cleanAddr = assertValidWirelessAddress(address);
  const res = await runCommand(adbPath, ["connect", cleanAddr], { env, timeoutMs: 10_000 });
  const output = `${res.stdout}\n${res.stderr}`.trim();
  const ok = res.code === 0 && !/unable to connect|failed|cannot connect|refused/iu.test(output);
  return { ok, message: output || (ok ? `已连接 ${cleanAddr}` : `连接失败：${cleanAddr}`) };
}

export async function disconnectWirelessDevice(
  adbPath: string,
  address: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: boolean; message: string }> {
  assertPosixHost();
  const cleanAddr = assertValidWirelessAddress(address);
  const res = await runCommand(adbPath, ["disconnect", cleanAddr], { env, timeoutMs: 6000 });
  const output = `${res.stdout}\n${res.stderr}`.trim();
  return { ok: res.code === 0, message: output || `已断开 ${cleanAddr}` };
}

export async function launchAndroidEmulator(
  emulatorPath: string,
  avdName: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ launched: boolean; pid?: number; message: string }> {
  assertPosixHost();
  const cleanAvd = assertValidAvd(avdName);
  const child = spawnProcess(emulatorPath, ["-avd", cleanAvd], {
    env,
    detached: true,
    stdio: "ignore",
  });
  const pid = child.pid;
  child.unref();
  return {
    launched: true,
    pid,
    message: `正在启动模拟器 ${cleanAvd}`,
  };
}
