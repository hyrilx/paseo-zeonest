import { spawn } from "node:child_process";
import { accessSync, constants as fsConstants, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  VALID_AVD_NAME_RE,
  VALID_DEVICE_SERIAL_RE,
  VALID_PACKAGE_NAME_RE,
  VALID_WIRELESS_ADDR_RE,
  type ToolProbeResult,
} from "../shared/contracts";
import type { AndroidWorkbenchPreferences } from "../shared/settings";

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface BinaryCommandResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  timedOut: boolean;
}

export function assertPosixHost(): void {
  if (process.platform === "win32") {
    throw new Error("工作台：Android 暂不支持 Windows 原生宿主环境。");
  }
}

export function assertValidSerial(serial: string): string {
  const trimmed = serial.trim();
  if (!trimmed || !VALID_DEVICE_SERIAL_RE.test(trimmed) || trimmed.startsWith("-")) {
    throw new Error(`无效的 Android 设备序列号：${serial}`);
  }
  return trimmed;
}

export function assertValidPackage(pkg: string): string {
  const trimmed = pkg.trim();
  if (!trimmed || !VALID_PACKAGE_NAME_RE.test(trimmed)) {
    throw new Error(`无效的应用包名：${pkg}`);
  }
  return trimmed;
}

export function assertValidAvd(avd: string): string {
  const trimmed = avd.trim();
  if (!trimmed || !VALID_AVD_NAME_RE.test(trimmed) || trimmed.startsWith("-")) {
    throw new Error(`无效的 AVD 名称：${avd}`);
  }
  return trimmed;
}

export function assertValidWirelessAddress(addr: string): string {
  const trimmed = addr.trim();
  if (!trimmed || !VALID_WIRELESS_ADDR_RE.test(trimmed) || trimmed.startsWith("-")) {
    throw new Error(`无效的无线 ADB 地址：${addr}`);
  }
  return trimmed;
}

export function posixSingleQuote(value: string): string {
  if (value.includes("\0")) {
    throw new Error("路径或参数不得包含空字节。");
  }
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * Splits user-provided CLI arguments with quote/backslash handling and no shell expansion.
 * Rejects control characters and NUL bytes.
 */
export function parseSafeArgs(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (/[\0\r\n]/u.test(trimmed)) {
    throw new Error("命令行参数不得包含换行或空字节。");
  }
  const args: string[] = [];
  let current = "";
  let quote: "\"" | "'" | null = null;
  let escaping = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? "";
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "\"" || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (quote) {
    throw new Error("命令行参数存在未闭合引号。");
  }
  if (escaping) current += "\\";
  if (current) args.push(current);
  return args;
}

export function isExecutableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDirectory(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function expandHomePath(raw: string, env: NodeJS.ProcessEnv = process.env): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const home = env.HOME || homedir();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/")) return join(home, trimmed.slice(2));
  return trimmed;
}

export function runCommand(
  bin: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    timeoutMs?: number;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
    stdin?: Buffer | string;
  } = {},
): Promise<CommandResult> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxStdout = options.maxStdoutBytes ?? 2 * 1024 * 1024;
  const maxStderr = options.maxStderrBytes ?? 256 * 1024;

  return new Promise((resolvePromise) => {
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let timedOut = false;

    const child = spawn(bin, args, {
      cwd: options.cwd ?? tmpdir(),
      env: options.env ?? process.env,
      shell: false,
      stdio: [options.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });

    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 1000);
    }, timeoutMs);

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin);
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes >= maxStdout) return;
      const remaining = maxStdout - stdoutBytes;
      const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
      stdoutChunks.push(slice);
      stdoutBytes += slice.length;
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes >= maxStderr) return;
      const remaining = maxStderr - stderrBytes;
      const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
      stderrChunks.push(slice);
      stderrBytes += slice.length;
    });

    const finish = (code: number | null, errorMessage?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const stderrText = Buffer.concat(stderrChunks).toString("utf8");
      resolvePromise({
        code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: errorMessage ? (stderrText ? `${stderrText}\n${errorMessage}` : errorMessage) : stderrText,
        timedOut,
      });
    };

    child.once("error", (err) => finish(null, err.message));
    child.once("close", (code) => finish(code));
  });
}

export function runBinaryCommand(
  bin: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    timeoutMs?: number;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
  } = {},
): Promise<BinaryCommandResult> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxStdout = options.maxStdoutBytes ?? 16 * 1024 * 1024;
  const maxStderr = options.maxStderrBytes ?? 256 * 1024;

  return new Promise((resolvePromise) => {
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let timedOut = false;

    const child = spawn(bin, args, {
      cwd: options.cwd ?? tmpdir(),
      env: options.env ?? process.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 1000);
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes >= maxStdout) return;
      const remaining = maxStdout - stdoutBytes;
      const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
      stdoutChunks.push(slice);
      stdoutBytes += slice.length;
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes >= maxStderr) return;
      const remaining = maxStderr - stderrBytes;
      const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
      stderrChunks.push(slice);
      stderrBytes += slice.length;
    });

    const finish = (code: number | null, errorMessage?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const stderrText = Buffer.concat(stderrChunks).toString("utf8");
      resolvePromise({
        code,
        stdout: Buffer.concat(stdoutChunks),
        stderr: errorMessage ? (stderrText ? `${stderrText}\n${errorMessage}` : errorMessage) : stderrText,
        timedOut,
      });
    };

    child.once("error", (err) => finish(null, err.message));
    child.once("close", (code) => finish(code));
  });
}

function searchDirs(env: NodeJS.ProcessEnv): { pathDirs: string[]; systemDirs: string[] } {
  const home = env.HOME || homedir();
  const pathDirs = (env.PATH ?? "")
    .split(":")
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && isAbsolute(p));
  const systemDirs = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".local", "bin"),
    "/usr/bin",
    "/bin",
  ];
  return { pathDirs, systemDirs };
}

function findInDirs(name: string, dirs: readonly string[]): string | undefined {
  for (const dir of new Set(dirs)) {
    const candidate = join(dir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return undefined;
}

export function detectAndroidSdkRoot(env: NodeJS.ProcessEnv): string | undefined {
  const home = env.HOME || homedir();
  const candidates = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    process.platform === "darwin" ? join(home, "Library", "Android", "sdk") : undefined,
    join(home, "Android", "Sdk"),
    join(home, "android-sdk"),
  ].filter((p): p is string => Boolean(p && isAbsolute(p)));

  for (const root of new Set(candidates)) {
    if (!isDirectory(root)) continue;
    if (
      isExecutableFile(join(root, "platform-tools", "adb")) ||
      isDirectory(join(root, "platform-tools")) ||
      isDirectory(join(root, "emulator"))
    ) {
      return root;
    }
  }
  return undefined;
}

export function parseAdbVersion(stdout: string): string | undefined {
  const versionLine = stdout
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .find((l) => /^Version\s+/iu.test(l));
  if (versionLine) return versionLine.replace(/^Version\s+/iu, "").trim();
  const bridgeLine = stdout
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .find((l) => /Android Debug Bridge version\s+/iu.test(l));
  return bridgeLine?.replace(/^.*version\s+/iu, "").trim();
}

export function parseScrcpyVersion(stdout: string): { version?: string; majorVersion?: number } {
  const match = /\bscrcpy\s+(\d+(?:\.\d+){1,3})\b/iu.exec(stdout);
  if (!match?.[1]) return {};
  const version = match[1];
  const major = Number.parseInt(version.split(".")[0] ?? "", 10);
  return {
    version,
    majorVersion: Number.isFinite(major) ? major : undefined,
  };
}

export function resolveScrcpyServerPath(
  scrcpyBin: string | undefined,
  env: NodeJS.ProcessEnv,
  configuredServerPath?: string,
): string | undefined {
  const explicit = configuredServerPath ? expandHomePath(configuredServerPath, env) : "";
  if (explicit) {
    return isRegularFile(explicit) ? explicit : undefined;
  }
  if (env.SCRCPY_SERVER_PATH && isRegularFile(env.SCRCPY_SERVER_PATH)) {
    return env.SCRCPY_SERVER_PATH;
  }

  const candidates: string[] = [];
  if (scrcpyBin) {
    const dirs = [dirname(scrcpyBin)];
    try {
      const real = realpathSync(scrcpyBin);
      const realDir = dirname(real);
      if (!dirs.includes(realDir)) dirs.push(realDir);
    } catch {
      // ignore
    }
    for (const dir of dirs) {
      candidates.push(
        resolve(dir, "..", "share", "scrcpy", "scrcpy-server"),
        resolve(dir, "..", "share", "scrcpy", "scrcpy-server.jar"),
        join(dir, "scrcpy-server"),
        join(dir, "scrcpy-server.jar"),
      );
    }
  }
  candidates.push(
    "/opt/homebrew/share/scrcpy/scrcpy-server",
    "/usr/local/share/scrcpy/scrcpy-server",
    "/usr/share/scrcpy/scrcpy-server",
  );

  for (const candidate of new Set(candidates)) {
    if (isRegularFile(candidate)) return candidate;
  }
  return undefined;
}

export async function probeTools(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<Pick<AndroidWorkbenchPreferences, "adbPath" | "scrcpyPath" | "scrcpyServerPath">> = {},
): Promise<ToolProbeResult> {
  const issues: string[] = [];
  const sdkRoot = detectAndroidSdkRoot(env);
  const { pathDirs, systemDirs } = searchDirs(env);

  // 1. Resolve adb
  let adb: ToolProbeResult["adb"];
  const explicitAdb = overrides.adbPath ? expandHomePath(overrides.adbPath, env) : "";
  if (explicitAdb) {
    if (isExecutableFile(explicitAdb)) {
      adb = { path: explicitAdb, source: "config" };
    } else {
      issues.push(`配置的 adb 路径不可执行：${explicitAdb}`);
    }
  } else {
    const sdkAdb = sdkRoot ? join(sdkRoot, "platform-tools", "adb") : undefined;
    if (sdkAdb && isExecutableFile(sdkAdb)) {
      adb = { path: sdkAdb, source: env.ANDROID_HOME || env.ANDROID_SDK_ROOT ? "env" : "sdk" };
    } else {
      const fromPath = findInDirs("adb", pathDirs);
      if (fromPath) adb = { path: fromPath, source: "path" };
      else {
        const fromSys = findInDirs("adb", systemDirs);
        if (fromSys) adb = { path: fromSys, source: "system" };
      }
    }
  }

  // 2. Resolve emulator
  let emulator: ToolProbeResult["emulator"];
  const sdkEmulator = sdkRoot ? join(sdkRoot, "emulator", "emulator") : undefined;
  if (sdkEmulator && isExecutableFile(sdkEmulator)) {
    emulator = { path: sdkEmulator, source: env.ANDROID_HOME || env.ANDROID_SDK_ROOT ? "env" : "sdk" };
  } else {
    const fromPath = findInDirs("emulator", pathDirs);
    if (fromPath) emulator = { path: fromPath, source: "path" };
  }

  // 3. Resolve scrcpy + scrcpy-server
  let scrcpy: ToolProbeResult["scrcpy"];
  const explicitScrcpy = overrides.scrcpyPath ? expandHomePath(overrides.scrcpyPath, env) : "";
  if (explicitScrcpy) {
    if (isExecutableFile(explicitScrcpy)) {
      scrcpy = { path: explicitScrcpy, source: "config" };
    } else {
      issues.push(`配置的 scrcpy 路径不可执行：${explicitScrcpy}`);
    }
  } else {
    const fromPath = findInDirs("scrcpy", pathDirs);
    if (fromPath) scrcpy = { path: fromPath, source: "path" };
    else {
      const fromSys = findInDirs("scrcpy", systemDirs);
      if (fromSys) scrcpy = { path: fromSys, source: "system" };
    }
  }

  const probeEnv: NodeJS.ProcessEnv = sdkRoot
    ? { ...env, ANDROID_HOME: sdkRoot, ANDROID_SDK_ROOT: sdkRoot }
    : env;

  await Promise.all([
    adb
      ? runCommand(adb.path, ["version"], { env: probeEnv, timeoutMs: 4000 }).then((res) => {
          if (res.code === 0) {
            adb.version = parseAdbVersion(res.stdout);
          } else {
            issues.push(`adb version 执行失败：${res.stderr.trim() || `退出码 ${String(res.code)}`}`);
          }
        })
      : Promise.resolve(),
    scrcpy
      ? runCommand(scrcpy.path, ["--version"], { env: probeEnv, timeoutMs: 4000 }).then((res) => {
          if (res.code === 0) {
            const parsed = parseScrcpyVersion(res.stdout + "\n" + res.stderr);
            scrcpy.version = parsed.version;
            scrcpy.majorVersion = parsed.majorVersion;
          }
        })
      : Promise.resolve(),
  ]);

  if (scrcpy) {
    scrcpy.serverPath = resolveScrcpyServerPath(scrcpy.path, env, overrides.scrcpyServerPath);
    if (overrides.scrcpyServerPath?.trim() && !scrcpy.serverPath) {
      issues.push(`配置的 scrcpy-server 文件不存在：${overrides.scrcpyServerPath.trim()}`);
    }
  } else if (overrides.scrcpyServerPath?.trim()) {
    const explicitServer = expandHomePath(overrides.scrcpyServerPath, env);
    if (!isRegularFile(explicitServer)) {
      issues.push(`配置的 scrcpy-server 文件不存在：${explicitServer}`);
    }
  }

  if (!adb) {
    const defaultHint = process.platform === "darwin" ? "~/Library/Android/sdk" : "~/Android/Sdk";
    issues.push(`未检测到 adb（请安装 Android Platform-Tools、设置 ANDROID_HOME 或在功能配置页手动指定，常见目录：${defaultHint}）`);
  }

  return { sdkRoot, adb, emulator, scrcpy, issues };
}
