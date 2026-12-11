import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { execCommand } from "@getpaseo/plugin/server";
import { MAX_PASEO_AGENT_TITLE_CHARS } from "../shared/settings";
import { resolvePaseoHome } from "./secrets";

export interface AgentRenamer {
  renameAgent(agentId: string, title: string, signal?: AbortSignal): Promise<void>;
}

export interface CliAgentRenamerOptions {
  env?: NodeJS.ProcessEnv;
  parentPid?: number;
  exec?: typeof execCommand;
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

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createCliAgentRenamer(options: CliAgentRenamerOptions = {}): AgentRenamer {
  const env = { ...(options.env ?? process.env) };
  const userHome = homedir();
  const home = resolvePaseoHome(env);
  env.PASEO_HOME = home;
  delete env.PASEO_HOST;

  const parentPid = options.parentPid ?? process.ppid;
  const exec = options.exec ?? execCommand;
  const resolveBinary = options.resolveBinary ?? (() => defaultResolvePaseoBinary(userHome));

  let verifiedBinary: string | null = null;
  let preflightPromise: Promise<string> | null = null;

  async function verifyBinary(signal?: AbortSignal): Promise<string> {
    if (verifiedBinary) return verifiedBinary;
    if (preflightPromise) return preflightPromise;

    preflightPromise = (async () => {
      const args = ["daemon", "status", "--home", home, "--json"];
      const execOptions = { env, timeout: 10_000, maxBuffer: 256 * 1024, signal };

      let binary = "paseo";
      let stdout: string;
      try {
        const result = await exec("paseo", args, execOptions);
        stdout = result.stdout;
      } catch (error) {
        if (!isEnoent(error)) throw error;
        const fallback = resolveBinary();
        if (!fallback) {
          throw new Error(`找不到 paseo CLI（${formatError(error)}），无法写回 Tab 标题。`);
        }
        binary = fallback;
        const result = await exec(fallback, args, execOptions);
        stdout = result.stdout;
      }

      let status: unknown;
      try {
        status = JSON.parse(stdout);
      } catch {
        throw new Error("无法解析 paseo daemon status 输出，已取消改名。");
      }
      if (
        !status
        || typeof status !== "object"
        || !("workerPid" in status)
        || status.workerPid !== parentPid
      ) {
        throw new Error("无法确认 paseo CLI 指向当前插件宿主（workerPid 不匹配），已取消写回 Tab 标题。");
      }
      verifiedBinary = binary;
      return binary;
    })().finally(() => {
      preflightPromise = null;
    });

    return preflightPromise;
  }

  return {
    async renameAgent(agentId: string, title: string, signal?: AbortSignal): Promise<void> {
      const trimmedId = agentId.trim();
      const trimmedTitle = title.trim();
      if (!trimmedId) throw new Error("缺少目标会话 ID。");
      if (!trimmedTitle) throw new Error("生成的标题为空，拒绝写回。");
      if ([...trimmedTitle].length > MAX_PASEO_AGENT_TITLE_CHARS) {
        throw new Error(`标题长度超过 Paseo 上限（${MAX_PASEO_AGENT_TITLE_CHARS}）。`);
      }

      const binary = await verifyBinary(signal);
      try {
        await exec(
          binary,
          ["agent", "update", trimmedId, "--name", trimmedTitle, "--home", home, "--json"],
          { env, timeout: 15_000, maxBuffer: 256 * 1024, signal },
        );
      } catch (error) {
        if (isEnoent(error)) {
          verifiedBinary = null;
        }
        throw new Error(`写回 Tab 标题失败：${formatError(error)}`);
      }
    },
  };
}
