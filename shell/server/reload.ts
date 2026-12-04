import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { execCommand, spawnProcess } from "@getpaseo/plugin/server";
import { errorMessage } from "../shared/lifetime";

interface Options {
  env?: NodeJS.ProcessEnv;
  parentPid?: number;
  exec?: typeof execCommand;
  spawn?: typeof spawnProcess;
  resolveBinary?: () => string | null;
}

function isEnoent(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "ENOENT") return true;
  return error instanceof Error && /\bENOENT\b/.test(error.message);
}

function isExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function defaultResolvePaseoBinary(homeDir: string): string | null {
  const candidates = process.platform === "win32"
    ? [
      path.join(homeDir, "AppData", "Roaming", "npm", "paseo.cmd"),
      path.join(homeDir, ".local", "bin", "paseo.exe"),
    ]
    : [
      "/opt/homebrew/bin/paseo",
      "/usr/local/bin/paseo",
      path.join(homeDir, ".local", "bin", "paseo"),
      path.join(homeDir, ".npm-global", "bin", "paseo"),
      path.join(homeDir, ".volta", "bin", "paseo"),
      "/Applications/Paseo.app/Contents/Resources/bin/paseo",
    ];
  return candidates.find(isExecutable) ?? null;
}

export function extractCliError(stderr: string, stdout: string, code: number | null, signal: NodeJS.Signals | null): string {
  const trimmedStderr = stderr.trim();
  const trimmedStdout = stdout.trim();
  if (trimmedStdout) {
    try {
      const parsed: unknown = JSON.parse(trimmedStdout);
      if (parsed && typeof parsed === "object") {
        if ("error" in parsed && typeof parsed.error === "string" && parsed.error.trim()) {
          return parsed.error.trim();
        }
        if ("message" in parsed && typeof parsed.message === "string" && parsed.message.trim()) {
          return parsed.message.trim();
        }
      }
    } catch {
      // Non-JSON stdout falls through to stderr/stdout text fallback.
    }
  }
  if (trimmedStderr) return trimmedStderr;
  if (trimmedStdout) return trimmedStdout;
  return `Paseo CLI 已退出（${signal ?? code}），请查看插件状态和日志。`;
}

/** CLI ownership stays separate from feature cleanup: self-reload must not await or kill it. */
export function createPluginReloader(options: Options = {}) {
  const env = { ...(options.env ?? process.env) };
  const userHome = homedir();
  const rawHome = env.PASEO_HOME ?? "~/.paseo";
  const home = path.resolve(rawHome === "~" ? userHome
    : rawHome.startsWith("~/") ? path.join(userHome, rawHome.slice(2)) : rawHome);
  env.PASEO_HOME = home;
  delete env.PASEO_HOST;
  const parentPid = options.parentPid ?? process.ppid;
  const exec = options.exec ?? execCommand;
  const spawn = options.spawn ?? spawnProcess;
  const resolveBinary = options.resolveBinary ?? (() => defaultResolvePaseoBinary(userHome));
  const controller = new AbortController();
  let pending: Promise<{ error: string | null }> | undefined;

  async function execPreflight() {
    const args = ["daemon", "status", "--home", home, "--json"];
    const execOptions = { env, timeout: 10_000, maxBuffer: 256 * 1024, signal: controller.signal };
    try {
      const result = await exec("paseo", args, execOptions);
      return { binary: "paseo", stdout: result.stdout };
    } catch (error) {
      if (!isEnoent(error)) throw error;
      const fallback = resolveBinary();
      if (!fallback) {
        throw new Error(`找不到 paseo CLI（${errorMessage(error)}）。请确认 daemon 的 PATH 包含 paseo，或在 Paseo 插件菜单中手动重新加载。`);
      }
      const result = await exec(fallback, args, execOptions);
      return { binary: fallback, stdout: result.stdout };
    }
  }

  async function run() {
    try {
      // --home ignores saved/remote CLI targets. Verify the live worker before any mutation.
      const { binary, stdout } = await execPreflight();
      const status: unknown = JSON.parse(stdout);
      if (!status || typeof status !== "object" || !("workerPid" in status)
        || status.workerPid !== parentPid) {
        throw new Error("无法确认 CLI 指向当前插件宿主，已取消重载。请在 Paseo 插件菜单中重新加载。");
      }
      if (controller.signal.aborted) throw new Error("插件正在停止，已取消重载。");

      return await new Promise<{ error: string | null }>((resolve) => {
        const child = spawn(binary, ["plugin", "reload", "zeonest", "--home", home, "--json"], {
          env, detached: true, stdio: ["ignore", "pipe", "pipe"],
        });
        let cliStdout = "";
        let cliStderr = "";
        let settled = false;
        const finish = (error: string | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          resolve({ error });
        };
        const timeout = setTimeout(() => {
          child.kill();
          finish("CLI 执行超时，重载结果尚未确认。请查看 Paseo 插件状态和日志。");
        }, 60_000);
        timeout.unref();
        child.stdout?.on("error", () => {});
        child.stderr?.on("error", () => {});
        child.stdout?.on("data", (chunk: Buffer) => { cliStdout = (cliStdout + chunk.toString()).slice(-4096); });
        child.stderr?.on("data", (chunk: Buffer) => { cliStderr = (cliStderr + chunk.toString()).slice(-4096); });
        child.once("error", (error) => finish(errorMessage(error)));
        child.once("close", (code, signal) => finish(
          code === 0 ? null : extractCliError(cliStderr, cliStdout, code, signal),
        ));
        child.unref();
      });
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }

  return {
    reload() {
      if (controller.signal.aborted) return Promise.resolve({ error: "插件正在停止，无法发起重载。" });
      // Multiple clients share the same command while it is running.
      pending ??= run().finally(() => { pending = undefined; });
      return pending;
    },
    dispose() {
      // Cancel preflight only. Awaiting or killing the detached reload would deadlock teardown.
      controller.abort();
    },
  };
}
