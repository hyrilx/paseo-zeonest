import { spawn } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export interface GitRunOptions {
  readonly?: boolean;
  stdin?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  allowNonZero?: boolean;
}

export interface GitRunResult {
  code: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export class GitCommandError extends Error {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;

  constructor(message: string, code: number, stdout: string, stderr: string) {
    super(message);
    this.name = "GitCommandError";
    this.code = code;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

export function workspaceRoot(directory: string): string {
  if (!isAbsolute(directory)) throw new Error("宿主返回的工作区目录无效");
  const resolved = realpathSync(directory);
  if (!lstatSync(resolved).isDirectory()) throw new Error("工作区目录不存在");
  return resolved;
}

export function insideRoot(root: string, target: string): boolean {
  const rel = relative(root, target);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

export function validateRelativePath(repoRoot: string, rel: string): string {
  if (!rel || rel.length > 2048 || /[\x00-\x1f\x7f]/u.test(rel)) {
    throw new Error("无效的文件路径");
  }
  const normalized = rel.replace(/\\/gu, "/");
  if (normalized.startsWith("/") || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error(`文件路径必须位于仓库内部：${rel}`);
  }
  const full = resolve(repoRoot, normalized);
  if (!insideRoot(repoRoot, full)) {
    throw new Error(`文件路径超出仓库范围：${rel}`);
  }
  return normalized;
}

export function validateRefName(ref: string): string {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.length > 512) throw new Error("无效的 Git 引用名称");
  if (trimmed.startsWith("-") || /[\x00-\x1f\x7f\s~^:?*[\]\\]/u.test(trimmed) || trimmed.includes("..")) {
    // Allow stash@{n} and HEAD~1 / HEAD^ for commit refs only via dedicated check
    if (/^(?:stash@\{\d+\}|HEAD(?:[~\^]\d*)*|[0-9a-f]{4,40})$/iu.test(trimmed)) {
      return trimmed;
    }
    throw new Error(`引用名称包含非法字符：${trimmed}`);
  }
  return trimmed;
}

export function validateNewBranchName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 256) throw new Error("分支名称不能为空");
  if (
    trimmed.startsWith("-") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.endsWith(".") ||
    trimmed.endsWith(".lock") ||
    trimmed.includes("..") ||
    trimmed.includes("//") ||
    trimmed.includes("@{") ||
    /[\x00-\x1f\x7f\s~^:?*[\]\\]/u.test(trimmed)
  ) {
    throw new Error(`无效的分支名称：${trimmed}`);
  }
  return trimmed;
}

export function cleanGitError(stderr: string, stdout: string, fallback: string): string {
  const text = (stderr.trim() || stdout.trim() || fallback)
    .replace(/^fatal:\s*/iu, "")
    .replace(/^error:\s*/iu, "")
    .trim();
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.slice(0, 4).join("\n") || fallback;
}

export function runGit(
  cwd: string,
  args: readonly string[],
  options: GitRunOptions = {},
): Promise<GitRunResult> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxOutputBytes = options.maxOutputBytes ?? 4 * 1024 * 1024;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    LC_ALL: "C",
    LANG: "C",
  };
  if (options.readonly) {
    env.GIT_OPTIONAL_LOCKS = "0";
  }

  return new Promise<GitRunResult>((resolvePromise, rejectPromise) => {
    const child = spawn("git", [...args], {
      cwd,
      env,
      shell: false,
      stdio: [options.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let truncated = false;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGTERM"); } catch {}
      setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 1000).unref();
      rejectPromise(new Error(`Git 命令执行超时（${Math.round(timeoutMs / 1000)}s）：git ${args[0] ?? ""}`));
    }, timeoutMs);
    timer.unref();

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes < maxOutputBytes) {
        const remaining = maxOutputBytes - stdoutBytes;
        stdoutChunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
        stdoutBytes += chunk.length;
        if (stdoutBytes > maxOutputBytes) truncated = true;
      } else {
        truncated = true;
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes < 256 * 1024) {
        stderrChunks.push(chunk);
        stderrBytes += chunk.length;
      }
    });

    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        rejectPromise(new Error("当前宿主环境未检测到 git 命令，请先安装 Git。"));
      } else {
        rejectPromise(err);
      }
    });

    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const exitCode = code ?? 1;
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (exitCode !== 0 && !options.allowNonZero) {
        rejectPromise(
          new GitCommandError(
            cleanGitError(stderr, stdout, `git ${args[0] ?? ""} 执行失败（退出码 ${exitCode}）`),
            exitCode,
            stdout,
            stderr,
          ),
        );
        return;
      }
      resolvePromise({ code: exitCode, stdout, stderr, truncated });
    });

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin, "utf8");
    }
  });
}
