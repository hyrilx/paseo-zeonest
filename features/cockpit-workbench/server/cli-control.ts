import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { resolvePaseoHomeDir } from "./runtime";

const execFileAsync = promisify(execFile);

const SAFE_AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{1,159}$/;
const CLI_TIMEOUT_MS = 15_000;
const CLI_MAX_BUFFER = 512 * 1024;

export interface CliExecResult {
  stdout: string;
  stderr: string;
}

export type CliExecFn = (
  binary: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number },
) => Promise<CliExecResult>;

export interface CliAgentControl {
  stopAgent(agentId: string, isAlive?: () => boolean): Promise<void>;
  renameAgent(agentId: string, title: string, isAlive?: () => boolean): Promise<string>;
}

function candidatePaseoBinaries(): string[] {
  const home = os.homedir();
  return [
    "paseo",
    "/opt/homebrew/bin/paseo",
    "/usr/local/bin/paseo",
    path.join(home, ".local", "bin", "paseo"),
    path.join(home, ".npm-global", "bin", "paseo"),
    path.join(home, ".volta", "bin", "paseo"),
  ];
}

function cleanChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PASEO_HOST;
  delete env.PASEO_SERVER_ID;
  delete env.PASEO_HOME;
  return env;
}

function validateAgentId(agentId: string): string {
  const trimmed = agentId.trim();
  if (!SAFE_AGENT_ID.test(trimmed)) {
    throw new Error("无效的 Agent ID。");
  }
  return trimmed;
}

function validateTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed || trimmed.length > 200) {
    throw new Error("标题长度必须在 1~200 字符之间。");
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new Error("标题不能包含换行或控制字符。");
    }
  }
  return trimmed;
}

function extractWorkerPid(stdout: string): number | null {
  try {
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    const direct = parsed.workerPid;
    if (typeof direct === "number" && Number.isInteger(direct) && direct > 0) {
      return direct;
    }
    const daemon = parsed.daemon as Record<string, unknown> | undefined;
    if (daemon && typeof daemon.workerPid === "number" && Number.isInteger(daemon.workerPid)) {
      return daemon.workerPid;
    }
    return null;
  } catch {
    return null;
  }
}

export function createCliAgentControl(options?: {
  execFileFn?: CliExecFn;
  homeDir?: string;
  expectedWorkerPid?: number;
}): CliAgentControl {
  const homeDir = options?.homeDir ?? resolvePaseoHomeDir();
  const expectedWorkerPid = options?.expectedWorkerPid ?? process.ppid;
  const runExec: CliExecFn =
    options?.execFileFn ??
    (async (binary, args, execOpts) => {
      const res = await execFileAsync(binary, args, {
        ...execOpts,
        windowsHide: true,
        encoding: "utf8",
      });
      return { stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
    });

  let resolvedBinary: string | null = null;

  async function execPaseo(args: string[]): Promise<CliExecResult> {
    const env = cleanChildEnv();
    const candidates = resolvedBinary ? [resolvedBinary] : candidatePaseoBinaries();
    let lastErr: unknown = null;

    for (const bin of candidates) {
      try {
        const res = await runExec(bin, args, {
          env,
          timeout: CLI_TIMEOUT_MS,
          maxBuffer: CLI_MAX_BUFFER,
        });
        resolvedBinary = bin;
        return res;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT") {
          lastErr = error;
          continue;
        }
        throw error;
      }
    }
    throw new Error(
      `未找到可用的 paseo CLI：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
    );
  }

  async function verifyWorkerPid(): Promise<void> {
    const status = await execPaseo(["daemon", "status", "--home", homeDir, "--json"]);
    const actualPid = extractWorkerPid(status.stdout);
    if (actualPid === null || actualPid !== expectedWorkerPid) {
      throw new Error(
        `目标 Paseo daemon workerPid 校验失败（预期 ${expectedWorkerPid}，实际 ${actualPid ?? "未知"}），已拒绝执行 CLI 操作。`,
      );
    }
  }

  return {
    async stopAgent(agentId: string, isAlive?: () => boolean): Promise<void> {
      const safeId = validateAgentId(agentId);
      if (isAlive && !isAlive()) throw new Error("工作台：驾驶舱 已停止。");
      await verifyWorkerPid();
      if (isAlive && !isAlive()) throw new Error("工作台：驾驶舱 已停止。");
      await execPaseo(["agent", "stop", safeId, "--home", homeDir, "--json"]);
    },
    async renameAgent(agentId: string, title: string, isAlive?: () => boolean): Promise<string> {
      const safeId = validateAgentId(agentId);
      const safeTitle = validateTitle(title);
      if (isAlive && !isAlive()) throw new Error("工作台：驾驶舱 已停止。");
      await verifyWorkerPid();
      if (isAlive && !isAlive()) throw new Error("工作台：驾驶舱 已停止。");
      await execPaseo(["agent", "update", safeId, "--name", safeTitle, "--home", homeDir, "--json"]);
      return safeTitle;
    },
  };
}
