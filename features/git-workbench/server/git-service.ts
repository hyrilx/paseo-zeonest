import { existsSync, openSync, closeSync, fstatSync, readSync, rmSync, statSync, watch, type FSWatcher } from "node:fs";
import { join, resolve } from "node:path";
import type {
  ActionMessage,
  BranchList,
  CommitDetailResult,
  CommitItem,
  CommitResult,
  CompareResult,
  DiffResult,
  FileChange,
  GitConsoleEntry,
  GitConsoleLogResult,
  LogResult,
  OperationState,
  RepoStatus,
  StashDetailResult,
  StashList,
} from "../shared/contracts";
import { parseUnifiedDiff } from "../shared/diff-parser";
import { DirectoryStore } from "./directory-store";
import {
  cleanGitError,
  GitCommandError,
  runGit,
  type GitRunOptions,
  type GitRunResult,
  validateNewBranchName,
  validateRefName,
  validateRelativePath,
} from "./git-exec";
import {
  LOG_FORMAT,
  parseForEachRef,
  parseLogZ,
  parseNameStatusZ,
  parseNumstatZ,
  parseStashList,
  parseStatusPorcelainV2,
  parseUpstreamTrackMap,
  REF_FORMAT_FAST,
  REF_TRACK_FORMAT,
  STASH_FORMAT,
} from "./git-parsers";

const MAX_DIFF_BYTES = 1024 * 1024;
const MAX_UNTRACKED_BYTES = 512 * 1024;
const MAX_CONSOLE_ENTRIES = 150;
const MAX_CONSOLE_OUTPUT = 16 * 1024;
const MAX_NUMSTAT_FILES = 250;
const MAX_LOCAL_BRANCHES = 400;
const MAX_REMOTE_BRANCHES = 400;
const MAX_TAGS = 200;
const MAX_TRACKED_LOCAL_AHEAD_BEHIND = 30;
const MAX_HEAD_COMMIT_CACHE = 64;
const MAX_COMMIT_DETAIL_CACHE = 32;
const FS_WATCH_DEBOUNCE_MS = 500;
const POST_MUTATION_FS_SUPPRESS_MS = 950;
const NULL_HOOKS_PATH = process.platform === "win32" ? "NUL" : "/dev/null";

function withSkipHooks(args: string[], noVerify?: boolean): string[] {
  return noVerify ? ["-c", `core.hooksPath=${NULL_HOOKS_PATH}`, ...args] : args;
}

function quoteArg(arg: string): string {
  if (/^[A-Za-z0-9._/:=@+-]+$/u.test(arg)) return arg;
  return `"${arg.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"').replace(/\n/gu, "\\n")}"`;
}

function formatGitCommand(args: readonly string[]): string {
  return `git ${args.map(quoteArg).join(" ")}`;
}

function clipOutput(text: string): string {
  const trimmed = text.trimEnd();
  if (trimmed.length <= MAX_CONSOLE_OUTPUT) return trimmed;
  return `${trimmed.slice(0, MAX_CONSOLE_OUTPUT)}\n…（输出过长已截断）`;
}

interface RepoContext {
  repoRoot: string;
  gitDir: string;
}

interface WatchEntry {
  listeners: Set<(reason: string) => void>;
  watchers: FSWatcher[];
  timer?: ReturnType<typeof setTimeout>;
  suppressFsUntil: number;
}

interface CachedRemotes {
  mtimeMs: number;
  remotes: string[];
}

export class GitService {
  private closed = false;
  private seq = 0;
  private consoleSeq = 0;
  private readonly watches = new Map<string, WatchEntry>();
  private readonly consoleLogs = new Map<string, GitConsoleEntry[]>();
  private readonly repoCache = new Map<string, RepoContext>();
  private readonly headCommitCache = new Map<string, { subject?: string; body?: string }>();
  private readonly remotesCache = new Map<string, CachedRemotes>();
  private readonly commitDetailCache = new Map<string, { commit: CommitItem; files: FileChange[] }>();
  readonly directories: DirectoryStore;

  constructor(options?: { dataDir?: string }) {
    this.directories = new DirectoryStore(options?.dataDir);
  }

  accept() {
    if (this.closed) throw new Error("Git 工作台已停止");
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.watches.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      for (const w of entry.watchers) {
        try { w.close(); } catch {}
      }
      entry.watchers.length = 0;
      entry.listeners.clear();
    }
    this.watches.clear();
    this.consoleLogs.clear();
    this.repoCache.clear();
    this.headCommitCache.clear();
    this.remotesCache.clear();
    this.commitDetailCache.clear();
  }

  private recordConsole(workspaceDir: string, entry: Omit<GitConsoleEntry, "id">) {
    const list = this.consoleLogs.get(workspaceDir) ?? [];
    list.push({
      ...entry,
      id: `cmd-${++this.consoleSeq}`,
      stdout: clipOutput(entry.stdout),
      stderr: clipOutput(entry.stderr),
    });
    if (list.length > MAX_CONSOLE_ENTRIES) {
      list.splice(0, list.length - MAX_CONSOLE_ENTRIES);
    }
    this.consoleLogs.set(workspaceDir, list);
  }

  private async execTracked(
    workspaceDir: string,
    cwd: string,
    args: readonly string[],
    options: GitRunOptions = {},
  ): Promise<GitRunResult> {
    const startedAt = Date.now();
    const command = formatGitCommand(args);
    try {
      const res = await runGit(cwd, args, options);
      this.recordConsole(workspaceDir, {
        timestamp: startedAt,
        command,
        exitCode: res.code,
        durationMs: Math.max(0, Date.now() - startedAt),
        stdout: res.stdout,
        stderr: res.stderr,
        ok: res.code === 0,
      });
      return res;
    } catch (error) {
      if (error instanceof GitCommandError) {
        this.recordConsole(workspaceDir, {
          timestamp: startedAt,
          command,
          exitCode: error.code,
          durationMs: Math.max(0, Date.now() - startedAt),
          stdout: error.stdout,
          stderr: error.stderr || error.message,
          ok: false,
        });
      } else {
        this.recordConsole(workspaceDir, {
          timestamp: startedAt,
          command,
          exitCode: 1,
          durationMs: Math.max(0, Date.now() - startedAt),
          stdout: "",
          stderr: error instanceof Error ? error.message : String(error),
          ok: false,
        });
      }
      this.notifyNow(workspaceDir, "console");
      throw error;
    }
  }

  getConsoleLog(workspaceDir: string): GitConsoleLogResult {
    this.accept();
    return { entries: [...(this.consoleLogs.get(workspaceDir) ?? [])] };
  }

  clearConsoleLog(workspaceDir: string): ActionMessage {
    this.accept();
    this.consoleLogs.delete(workspaceDir);
    this.notifyNow(workspaceDir, "console");
    return { message: "已清空 Git 命令行输出" };
  }

  subscribe(workspaceDir: string, onChange: (seq: number, reason: string) => void): () => void {
    this.accept();
    let entry = this.watches.get(workspaceDir);
    if (!entry) {
      entry = { listeners: new Set(), watchers: [], suppressFsUntil: 0 };
      this.watches.set(workspaceDir, entry);
      void this.attachFsWatchers(workspaceDir, entry);
    }
    const listener = (reason: string) => {
      onChange(++this.seq, reason);
    };
    entry.listeners.add(listener);

    return () => {
      const current = this.watches.get(workspaceDir);
      if (!current) return;
      current.listeners.delete(listener);
      if (current.listeners.size === 0) {
        if (current.timer) clearTimeout(current.timer);
        for (const w of current.watchers) {
          try { w.close(); } catch {}
        }
        this.watches.delete(workspaceDir);
      }
    };
  }

  private async attachFsWatchers(workspaceDir: string, entry: WatchEntry) {
    try {
      const ctx = await this.detectRepo(workspaceDir);
      if (this.closed || this.watches.get(workspaceDir) !== entry || !ctx) return;
      const targets = [
        ctx.gitDir,
        join(ctx.gitDir, "refs", "heads"),
        ctx.repoRoot,
      ];
      for (const target of targets) {
        if (!existsSync(target)) continue;
        try {
          const w = watch(target, { persistent: false }, (_eventType, filename) => {
            if (
              typeof filename === "string" &&
              (filename.endsWith(".lock") ||
                filename === "node_modules" ||
                filename === ".git" ||
                filename === ".DS_Store" ||
                filename === "COMMIT_EDITMSG" ||
                filename === "ORIG_HEAD" ||
                filename === "gc.pid")
            ) {
              return;
            }
            const current = this.watches.get(workspaceDir);
            if (!current || Date.now() < current.suppressFsUntil) return;
            this.scheduleNotify(workspaceDir, target === ctx.repoRoot ? "fs-worktree" : "fs");
          });
          w.on("error", () => {});
          entry.watchers.push(w);
        } catch {
          // Best-effort filesystem watching
        }
      }
    } catch {
      // Ignore if not a git repo yet
    }
  }

  private scheduleNotify(workspaceDir: string, reason: string) {
    const entry = this.watches.get(workspaceDir);
    if (!entry || this.closed) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (this.closed || Date.now() < entry.suppressFsUntil) return;
      for (const listener of [...entry.listeners]) {
        try { listener(reason); } catch {}
      }
    }, FS_WATCH_DEBOUNCE_MS);
    entry.timer.unref();
  }

  private notifyNow(workspaceDir: string, reason: string) {
    const entry = this.watches.get(workspaceDir);
    if (!entry || this.closed) return;
    if (reason !== "console") {
      entry.suppressFsUntil = Date.now() + POST_MUTATION_FS_SUPPRESS_MS;
    }
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    for (const listener of [...entry.listeners]) {
      try { listener(reason); } catch {}
    }
  }

  private async detectRepo(workspaceDir: string): Promise<RepoContext | null> {
    const cached = this.repoCache.get(workspaceDir);
    if (cached) {
      if (existsSync(cached.gitDir)) return cached;
      this.repoCache.delete(workspaceDir);
    }
    const res = await runGit(
      workspaceDir,
      ["rev-parse", "--show-toplevel", "--git-dir"],
      { readonly: true, allowNonZero: true },
    );
    if (res.code !== 0) return null;
    const lines = res.stdout.replace(/\r?\n$/u, "").split(/\r?\n/u).filter((l) => l.length > 0);
    if (lines.length < 2) return null;
    const repoRoot = lines[0]!;
    const rawGitDir = lines[1]!;
    const gitDir = resolve(workspaceDir, rawGitDir);
    const ctx = { repoRoot, gitDir };
    this.repoCache.set(workspaceDir, ctx);
    return ctx;
  }

  private async getRemotesCached(ctx: RepoContext): Promise<string[]> {
    const configPath = join(ctx.gitDir, "config");
    let mtimeMs = -1;
    try {
      mtimeMs = statSync(configPath).mtimeMs;
    } catch {}
    const cached = this.remotesCache.get(ctx.gitDir);
    if (cached && mtimeMs !== -1 && cached.mtimeMs === mtimeMs) {
      return cached.remotes;
    }
    const remotesRes = await runGit(ctx.repoRoot, ["remote"], { readonly: true, allowNonZero: true });
    const remotes = remotesRes.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    if (mtimeMs !== -1) {
      this.remotesCache.set(ctx.gitDir, { mtimeMs, remotes });
    }
    return remotes;
  }

  private async getHeadCommitCached(
    ctx: RepoContext,
    headOid: string | undefined,
  ): Promise<{ subject?: string; body?: string }> {
    if (!headOid) return {};
    const cacheKey = `${ctx.repoRoot}:${headOid}`;
    const cached = this.headCommitCache.get(cacheKey);
    if (cached) return cached;

    const headLogRes = await runGit(
      ctx.repoRoot,
      ["log", "-n", "1", "--format=%s%x1f%b", headOid],
      { readonly: true, allowNonZero: true },
    );
    let subject: string | undefined;
    let body: string | undefined;
    if (headLogRes.code === 0 && headLogRes.stdout.trim()) {
      const [subj, ...rest] = headLogRes.stdout.split("\x1f");
      subject = subj?.trim() || undefined;
      body = rest.join("\x1f").trim() || undefined;
    }
    const entry = { subject, body };
    if (this.headCommitCache.size >= MAX_HEAD_COMMIT_CACHE) {
      const oldest = this.headCommitCache.keys().next().value;
      if (oldest) this.headCommitCache.delete(oldest);
    }
    this.headCommitCache.set(cacheKey, entry);
    return entry;
  }

  private async requireRepo(workspaceDir: string): Promise<RepoContext> {
    this.accept();
    const ctx = await this.detectRepo(workspaceDir);
    if (!ctx) throw new Error("当前工作区不是 Git 仓库");
    return ctx;
  }

  private detectOperationState(gitDir: string): OperationState {
    if (existsSync(join(gitDir, "MERGE_HEAD"))) return "merging";
    if (existsSync(join(gitDir, "rebase-merge")) || existsSync(join(gitDir, "rebase-apply"))) return "rebasing";
    if (existsSync(join(gitDir, "CHERRY_PICK_HEAD"))) return "cherry-picking";
    if (existsSync(join(gitDir, "REVERT_HEAD"))) return "reverting";
    return "none";
  }

  async status(workspaceDir: string): Promise<RepoStatus> {
    this.accept();
    const ctx = await this.detectRepo(workspaceDir);
    if (!ctx) {
      return {
        isGitRepo: false,
        detached: false,
        unborn: false,
        ahead: 0,
        behind: 0,
        operationState: "none",
        staged: [],
        unstaged: [],
        untracked: [],
        conflicted: [],
        remotes: [],
      };
    }

    const [statusRes, remotes] = await Promise.all([
      runGit(ctx.repoRoot, ["status", "--porcelain=v2", "--branch", "-z", "-uall"], { readonly: true }),
      this.getRemotesCached(ctx),
    ]);

    const parsed = parseStatusPorcelainV2(statusRes.stdout);

    // Only spawn numstat / head-log subprocesses when actually needed and within safe bounds
    const needUnstagedStat = parsed.unstaged.length > 0 && parsed.unstaged.length <= MAX_NUMSTAT_FILES;
    const needStagedStat = parsed.staged.length > 0 && parsed.staged.length <= MAX_NUMSTAT_FILES;

    const [unstagedStatRes, stagedStatRes, headCommit] = await Promise.all([
      needUnstagedStat
        ? runGit(ctx.repoRoot, ["diff", "--numstat", "-z"], { readonly: true, allowNonZero: true })
        : Promise.resolve(undefined),
      needStagedStat
        ? runGit(ctx.repoRoot, ["diff", "--cached", "--numstat", "-z"], { readonly: true, allowNonZero: true })
        : Promise.resolve(undefined),
      parsed.unborn ? Promise.resolve<{ subject?: string; body?: string }>({}) : this.getHeadCommitCached(ctx, parsed.headOid),
    ]);

    if (unstagedStatRes) {
      const unstagedStats = parseNumstatZ(unstagedStatRes.stdout);
      for (const file of parsed.unstaged) {
        const stat = unstagedStats.get(file.path);
        if (stat) {
          file.binary = stat.binary;
          file.additions = stat.additions;
          file.deletions = stat.deletions;
        }
      }
    }
    if (stagedStatRes) {
      const stagedStats = parseNumstatZ(stagedStatRes.stdout);
      for (const file of parsed.staged) {
        const stat = stagedStats.get(file.path);
        if (stat) {
          file.binary = stat.binary;
          file.additions = stat.additions;
          file.deletions = stat.deletions;
        }
      }
    }

    return {
      isGitRepo: true,
      repoRoot: ctx.repoRoot,
      branch: parsed.branch,
      headOid: parsed.headOid,
      detached: parsed.detached,
      unborn: parsed.unborn,
      upstream: parsed.upstream,
      ahead: parsed.ahead,
      behind: parsed.behind,
      operationState: this.detectOperationState(ctx.gitDir),
      staged: parsed.staged,
      unstaged: parsed.unstaged,
      untracked: parsed.untracked,
      conflicted: parsed.conflicted,
      remotes,
      lastCommitSubject: headCommit.subject,
      lastCommitBody: headCommit.body,
    };
  }

  async branches(workspaceDir: string): Promise<BranchList> {
    const ctx = await this.requireRepo(workspaceDir);
    // Split ref queries and omit %(upstream:track) from remotes/tags & bulk scans so large repos
    // with thousands of refs never stall on per-branch rev-list graph walks.
    const [localRes, trackRes, remoteRes, tagRes] = await Promise.all([
      runGit(
        ctx.repoRoot,
        ["for-each-ref", "--sort=-committerdate", `--count=${MAX_LOCAL_BRANCHES + 1}`, `--format=${REF_FORMAT_FAST}`, "refs/heads"],
        { readonly: true, allowNonZero: true },
      ),
      runGit(
        ctx.repoRoot,
        ["for-each-ref", "--sort=-committerdate", `--count=${MAX_TRACKED_LOCAL_AHEAD_BEHIND}`, `--format=${REF_TRACK_FORMAT}`, "refs/heads"],
        { readonly: true, allowNonZero: true },
      ),
      runGit(
        ctx.repoRoot,
        ["for-each-ref", "--sort=-committerdate", `--count=${MAX_REMOTE_BRANCHES + 1}`, `--format=${REF_FORMAT_FAST}`, "refs/remotes"],
        { readonly: true, allowNonZero: true },
      ),
      runGit(
        ctx.repoRoot,
        ["for-each-ref", "--sort=-committerdate", `--count=${MAX_TAGS + 1}`, `--format=${REF_FORMAT_FAST}`, "refs/tags"],
        { readonly: true, allowNonZero: true },
      ),
    ]);

    const parsedLocal = parseForEachRef(localRes.stdout).local;
    const parsedRemote = parseForEachRef(remoteRes.stdout).remote;
    const parsedTags = parseForEachRef(tagRes.stdout).tags;

    const trackMap = parseUpstreamTrackMap(trackRes.stdout);
    for (const branch of parsedLocal) {
      const tr = trackMap.get(branch.fullName);
      if (tr) {
        branch.ahead = tr.ahead;
        branch.behind = tr.behind;
      }
    }

    const localTruncated = parsedLocal.length > MAX_LOCAL_BRANCHES;
    const remoteTruncated = parsedRemote.length > MAX_REMOTE_BRANCHES;
    const tagsTruncated = parsedTags.length > MAX_TAGS;

    return {
      local: localTruncated ? parsedLocal.slice(0, MAX_LOCAL_BRANCHES) : parsedLocal,
      remote: remoteTruncated ? parsedRemote.slice(0, MAX_REMOTE_BRANCHES) : parsedRemote,
      tags: tagsTruncated ? parsedTags.slice(0, MAX_TAGS) : parsedTags,
      ...(localTruncated ? { localTruncated: true } : {}),
      ...(remoteTruncated ? { remoteTruncated: true } : {}),
      ...(tagsTruncated ? { tagsTruncated: true } : {}),
    };
  }

  async log(
    workspaceDir: string,
    opts: {
      ref?: string;
      all?: boolean;
      limit?: number;
      skip?: number;
      search?: string;
      author?: string;
      path?: string;
      commit?: string;
      firstParent?: boolean;
    } = {},
  ): Promise<LogResult> {
    const ctx = await this.requireRepo(workspaceDir);
    const limit = Math.min(Math.max(opts.limit ?? 60, 1), 300);
    const skip = Math.max(opts.skip ?? 0, 0);

    const commitFilter = opts.commit?.trim();
    let resolvedCommit: string | undefined;
    if (commitFilter) {
      const validRev = validateRefName(commitFilter);
      const revCheck = await runGit(ctx.repoRoot, ["rev-parse", "--verify", `${validRev}^{commit}`], {
        readonly: true,
        allowNonZero: true,
      });
      if (revCheck.code !== 0) {
        return { commits: [], hasMore: false };
      }
      resolvedCommit = revCheck.stdout.trim();
    }

    // Use streaming reverse-chronological order (default git log priority queue) instead of
    // --topo-order, which forces Git to traverse the entire reachable DAG across 10k+ commits
    // before emitting the first page.
    const args = [
      "log",
      "--decorate=full",
      "-z",
      `--format=${LOG_FORMAT}`,
      "-n",
      String(resolvedCommit ? 1 : limit + 1),
      `--skip=${resolvedCommit ? 0 : skip}`,
    ];
    if (opts.firstParent) args.push("--first-parent");
    if (opts.search?.trim()) {
      args.push("--regexp-ignore-case", `--grep=${opts.search.trim()}`);
    }
    if (opts.author?.trim()) {
      args.push("--regexp-ignore-case", `--author=${opts.author.trim()}`);
    }
    if (resolvedCommit) {
      args.push(resolvedCommit);
    } else if (opts.ref) {
      args.push(validateRefName(opts.ref));
    } else if (opts.all !== false) {
      args.push("--exclude=refs/stash", "--all");
    }

    if (opts.path?.trim()) {
      const cleanedPath = opts.path.trim().replace(/^\/+|\/+$/gu, "");
      if (cleanedPath) {
        args.push("--", validateRelativePath(ctx.repoRoot, cleanedPath));
      }
    }

    const res = await runGit(ctx.repoRoot, args, { readonly: true, allowNonZero: true });
    if (res.code !== 0) {
      // Unborn repository (no commits yet)
      if (res.stderr.includes("does not have any commits yet") || res.stderr.includes("bad default revision")) {
        return { commits: [], hasMore: false };
      }
      throw new GitCommandError(cleanGitError(res.stderr, res.stdout, "读取提交日志失败"), res.code, res.stdout, res.stderr);
    }

    const parsed = parseLogZ(res.stdout);
    const hasMore = !resolvedCommit && parsed.length > limit;
    return {
      commits: hasMore ? parsed.slice(0, limit) : parsed,
      hasMore,
    };
  }

  async diff(
    workspaceDir: string,
    opts: { scope: "unstaged" | "staged" | "untracked" | "conflicted"; path: string; ignoreWhitespace?: boolean },
  ): Promise<DiffResult> {
    const ctx = await this.requireRepo(workspaceDir);
    const filePath = validateRelativePath(ctx.repoRoot, opts.path);

    if (opts.scope === "untracked") {
      return this.buildUntrackedDiff(ctx.repoRoot, filePath);
    }

    const args = ["diff", "--no-ext-diff", "--no-color", "--unified=3"];
    if (opts.scope === "staged") args.push("--cached");
    if (opts.ignoreWhitespace) args.push("-w");
    args.push("--", filePath);

    const res = await runGit(ctx.repoRoot, args, { readonly: true, maxOutputBytes: MAX_DIFF_BYTES });
    return this.formatDiffResult(filePath, res.stdout, res.truncated);
  }

  private buildUntrackedDiff(repoRoot: string, filePath: string): DiffResult {
    const absPath = resolve(repoRoot, filePath);
    let fd: number | undefined;
    try {
      fd = openSync(absPath, "r");
      const stat = fstatSync(fd);
      if (!stat.isFile()) {
        return {
          path: filePath,
          raw: "",
          binary: false,
          truncated: false,
          additions: 0,
          deletions: 0,
          emptyReason: "非普通文件，无法预览差异。",
        };
      }
      const readLen = Math.min(stat.size, MAX_UNTRACKED_BYTES);
      const buf = Buffer.allocUnsafe(readLen);
      let offset = 0;
      while (offset < readLen) {
        const n = readSync(fd, buf, offset, readLen - offset, offset);
        if (!n) break;
        offset += n;
      }
      const slice = buf.subarray(0, offset);
      // Binary heuristic: NUL byte in initial 8KB
      const probeLen = Math.min(slice.length, 8192);
      for (let i = 0; i < probeLen; i++) {
        if (slice[i] === 0) {
          return {
            path: filePath,
            raw: "",
            binary: true,
            truncated: false,
            additions: 0,
            deletions: 0,
            emptyReason: "二进制文件，无法展示文本差异。",
          };
        }
      }
      const text = slice.toString("utf8");
      const truncated = stat.size > MAX_UNTRACKED_BYTES;
      if (!text) {
        return {
          path: filePath,
          raw: "",
          binary: false,
          truncated: false,
          additions: 0,
          deletions: 0,
          emptyReason: "空文件（0 字节）。",
        };
      }
      const lines = text.replace(/\r\n/gu, "\n").split("\n");
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      const raw = [
        `diff --git a/${filePath} b/${filePath}`,
        "new file mode 100644",
        "--- /dev/null",
        `+++ b/${filePath}`,
        `@@ -0,0 +1,${lines.length} @@`,
        ...lines.map((l) => `+${l}`),
      ].join("\n") + "\n";

      return {
        path: filePath,
        raw,
        binary: false,
        truncated,
        additions: lines.length,
        deletions: 0,
      };
    } catch {
      return {
        path: filePath,
        raw: "",
        binary: false,
        truncated: false,
        additions: 0,
        deletions: 0,
        emptyReason: "无法读取文件内容。",
      };
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd); } catch {}
      }
    }
  }

  private formatDiffResult(filePath: string, stdout: string, truncated: boolean): DiffResult {
    const parsed = parseUnifiedDiff(stdout);
    if (parsed.isBinary) {
      return {
        path: filePath,
        raw: stdout,
        binary: true,
        truncated,
        additions: 0,
        deletions: 0,
        emptyReason: "二进制文件变更，无法展示文本差异。",
      };
    }
    return {
      path: filePath,
      raw: stdout,
      binary: false,
      truncated,
      additions: parsed.additions,
      deletions: parsed.deletions,
      emptyReason: !stdout.trim() ? "当前范围下没有文本差异（可能仅包含空白或权限变更）。" : undefined,
    };
  }

  async commitDetail(
    workspaceDir: string,
    opts: { hash: string; path?: string; ignoreWhitespace?: boolean },
  ): Promise<CommitDetailResult> {
    const ctx = await this.requireRepo(workspaceDir);
    const hash = validateRefName(opts.hash);
    const isImmutableHash = /^[0-9a-f]{40}$/iu.test(hash);
    const cacheKey = isImmutableHash ? `${ctx.repoRoot}:${hash.toLowerCase()}` : undefined;

    let commit: CommitItem;
    let files: FileChange[];
    const cached = cacheKey ? this.commitDetailCache.get(cacheKey) : undefined;
    if (cached) {
      commit = cached.commit;
      files = cached.files;
    } else {
      const [metaRes, filesRes, numstatRes] = await Promise.all([
        runGit(ctx.repoRoot, ["log", "-n", "1", "--decorate=full", "-z", `--format=${LOG_FORMAT}`, hash], { readonly: true }),
        runGit(ctx.repoRoot, ["diff-tree", "--root", "--no-commit-id", "-r", "-M", "-m", "--first-parent", "--name-status", "-z", hash], { readonly: true }),
        runGit(ctx.repoRoot, ["diff-tree", "--root", "--no-commit-id", "-r", "-M", "-m", "--first-parent", "--numstat", "-z", hash], { readonly: true }),
      ]);

      const commits = parseLogZ(metaRes.stdout);
      const found = commits[0];
      if (!found) throw new Error(`找不到提交：${hash}`);
      commit = found;
      files = this.attachNumstat(parseNameStatusZ(filesRes.stdout), parseNumstatZ(numstatRes.stdout));

      if (cacheKey) {
        if (this.commitDetailCache.size >= MAX_COMMIT_DETAIL_CACHE) {
          const oldest = this.commitDetailCache.keys().next().value;
          if (oldest) this.commitDetailCache.delete(oldest);
        }
        this.commitDetailCache.set(cacheKey, { commit, files });
      }
    }

    const targetPath = opts.path ? validateRelativePath(ctx.repoRoot, opts.path) : files[0]?.path;
    let diff: DiffResult | undefined;

    if (targetPath) {
      const diffArgs = ["show", "--format=", "--no-ext-diff", "--no-color", "--unified=3", "-m", "--first-parent"];
      if (opts.ignoreWhitespace) diffArgs.push("-w");
      diffArgs.push(hash, "--", targetPath);
      const diffRes = await runGit(ctx.repoRoot, diffArgs, { readonly: true, maxOutputBytes: MAX_DIFF_BYTES });
      diff = this.formatDiffResult(targetPath, diffRes.stdout, diffRes.truncated);
    }

    return { commit, files, diff };
  }

  async compare(
    workspaceDir: string,
    opts: { baseRef: string; targetRef: string; path?: string; ignoreWhitespace?: boolean },
  ): Promise<CompareResult> {
    const ctx = await this.requireRepo(workspaceDir);
    const baseRef = validateRefName(opts.baseRef);
    const targetRef = validateRefName(opts.targetRef);
    const range = `${baseRef}..${targetRef}`;

    const [commitsRes, filesRes, numstatRes] = await Promise.all([
      runGit(ctx.repoRoot, ["log", "--decorate=full", "-z", `--format=${LOG_FORMAT}`, "-n", "100", range], { readonly: true }),
      runGit(ctx.repoRoot, ["diff", "--name-status", "-M", "-z", baseRef, targetRef], { readonly: true }),
      runGit(ctx.repoRoot, ["diff", "--numstat", "-M", "-z", baseRef, targetRef], { readonly: true }),
    ]);

    const commits = parseLogZ(commitsRes.stdout);
    const files = this.attachNumstat(parseNameStatusZ(filesRes.stdout), parseNumstatZ(numstatRes.stdout));
    const targetPath = opts.path ? validateRelativePath(ctx.repoRoot, opts.path) : files[0]?.path;
    let diff: DiffResult | undefined;

    if (targetPath) {
      const diffArgs = ["diff", "--no-ext-diff", "--no-color", "--unified=3"];
      if (opts.ignoreWhitespace) diffArgs.push("-w");
      diffArgs.push(baseRef, targetRef, "--", targetPath);
      const diffRes = await runGit(ctx.repoRoot, diffArgs, { readonly: true, maxOutputBytes: MAX_DIFF_BYTES });
      diff = this.formatDiffResult(targetPath, diffRes.stdout, diffRes.truncated);
    }

    return { baseRef, targetRef, commits, files, diff };
  }

  async stashes(workspaceDir: string): Promise<StashList> {
    const ctx = await this.requireRepo(workspaceDir);
    const res = await runGit(ctx.repoRoot, ["stash", "list", `--format=${STASH_FORMAT}`], { readonly: true, allowNonZero: true });
    return { stashes: parseStashList(res.stdout) };
  }

  async stashDetail(
    workspaceDir: string,
    opts: { ref: string; path?: string; ignoreWhitespace?: boolean },
  ): Promise<StashDetailResult> {
    const ctx = await this.requireRepo(workspaceDir);
    const ref = validateRefName(opts.ref);
    const list = await this.stashes(workspaceDir);
    const stash = list.stashes.find((s) => s.ref === ref);
    if (!stash) throw new Error(`找不到暂存记录：${ref}`);

    const [filesRes, numstatRes] = await Promise.all([
      runGit(ctx.repoRoot, ["stash", "show", "--include-untracked", "--name-status", "-z", ref], { readonly: true, allowNonZero: true }),
      runGit(ctx.repoRoot, ["stash", "show", "--include-untracked", "--numstat", "-z", ref], { readonly: true, allowNonZero: true }),
    ]);

    const files = this.attachNumstat(parseNameStatusZ(filesRes.stdout), parseNumstatZ(numstatRes.stdout));
    const targetPath = opts.path ? validateRelativePath(ctx.repoRoot, opts.path) : files[0]?.path;
    let diff: DiffResult | undefined;

    if (targetPath) {
      const diffArgs = ["stash", "show", "-p", "--include-untracked", "--no-ext-diff", "--no-color", "--unified=3"];
      if (opts.ignoreWhitespace) diffArgs.push("-w");
      diffArgs.push(ref, "--", targetPath);
      const diffRes = await runGit(ctx.repoRoot, diffArgs, { readonly: true, allowNonZero: true, maxOutputBytes: MAX_DIFF_BYTES });
      if (diffRes.stdout.trim()) {
        diff = this.formatDiffResult(targetPath, diffRes.stdout, diffRes.truncated);
      } else {
        // Untracked files saved in a stash live on the 3rd parent (<ref>^3)
        const untrackedArgs = ["show", "--format=", "--no-ext-diff", "--no-color", "--unified=3"];
        if (opts.ignoreWhitespace) untrackedArgs.push("-w");
        untrackedArgs.push(`${ref}^3`, "--", targetPath);
        const untrackedRes = await runGit(ctx.repoRoot, untrackedArgs, { readonly: true, allowNonZero: true, maxOutputBytes: MAX_DIFF_BYTES });
        diff = this.formatDiffResult(targetPath, untrackedRes.stdout, untrackedRes.truncated);
      }
    }

    return { stash, files, diff };
  }

  private attachNumstat(files: FileChange[], stats: ReturnType<typeof parseNumstatZ>): FileChange[] {
    return files.map((file) => {
      const stat = stats.get(file.path);
      if (!stat) return file;
      return {
        ...file,
        binary: stat.binary,
        additions: stat.additions,
        deletions: stat.deletions,
      };
    });
  }

  // ---- Mutations ----

  async initRepo(workspaceDir: string): Promise<ActionMessage> {
    this.accept();
    await this.execTracked(workspaceDir, workspaceDir, ["init"]);
    this.repoCache.delete(workspaceDir);
    this.notifyNow(workspaceDir, "init");
    const entry = this.watches.get(workspaceDir);
    if (entry && entry.watchers.length === 0) {
      void this.attachFsWatchers(workspaceDir, entry);
    }
    return { message: "已初始化 Git 仓库" };
  }

  async stage(workspaceDir: string, paths: "all" | string[]): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    if (paths === "all") {
      await this.execTracked(workspaceDir, ctx.repoRoot, ["add", "-A"]);
      this.notifyNow(workspaceDir, "stage");
      return { message: "已暂存全部变更" };
    }
    const valid = paths.map((p) => validateRelativePath(ctx.repoRoot, p));
    await this.execTracked(workspaceDir, ctx.repoRoot, ["add", "--", ...valid]);
    this.notifyNow(workspaceDir, "stage");
    return { message: valid.length === 1 ? `已暂存 ${valid[0]}` : `已暂存 ${valid.length} 个文件` };
  }

  async unstage(workspaceDir: string, paths: "all" | string[]): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const hasHead = (await runGit(ctx.repoRoot, ["rev-parse", "--verify", "HEAD"], { readonly: true, allowNonZero: true })).code === 0;
    if (paths === "all") {
      if (hasHead) {
        await this.execTracked(workspaceDir, ctx.repoRoot, ["reset", "HEAD", "--"]);
      } else {
        await this.execTracked(workspaceDir, ctx.repoRoot, ["rm", "-r", "--cached", "--ignore-unmatch", "."]);
      }
      this.notifyNow(workspaceDir, "unstage");
      return { message: "已取消全部暂存" };
    }
    const valid = paths.map((p) => validateRelativePath(ctx.repoRoot, p));
    if (hasHead) {
      await this.execTracked(workspaceDir, ctx.repoRoot, ["reset", "HEAD", "--", ...valid]);
    } else {
      await this.execTracked(workspaceDir, ctx.repoRoot, ["rm", "--cached", "--ignore-unmatch", "--", ...valid]);
    }
    this.notifyNow(workspaceDir, "unstage");
    return { message: valid.length === 1 ? `已取消暂存 ${valid[0]}` : `已取消暂存 ${valid.length} 个文件` };
  }

  async discard(
    workspaceDir: string,
    paths: string[] | undefined,
    untracked?: boolean,
    items?: Array<{ path: string; untracked: boolean }>,
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const trackedList: string[] = [];
    const untrackedList: string[] = [];

    if (items && items.length > 0) {
      for (const item of items) {
        const valid = validateRelativePath(ctx.repoRoot, item.path);
        if (item.untracked) untrackedList.push(valid);
        else trackedList.push(valid);
      }
    } else if (paths && paths.length > 0) {
      for (const p of paths) {
        const valid = validateRelativePath(ctx.repoRoot, p);
        if (untracked) untrackedList.push(valid);
        else trackedList.push(valid);
      }
    } else {
      throw new Error("未选择要回退的文件");
    }

    if (trackedList.length > 0) {
      await this.execTracked(workspaceDir, ctx.repoRoot, ["checkout", "--", ...trackedList]);
    }
    if (untrackedList.length > 0) {
      const startedAt = Date.now();
      for (const rel of untrackedList) {
        rmSync(resolve(ctx.repoRoot, rel), { recursive: true, force: true });
      }
      this.recordConsole(workspaceDir, {
        timestamp: startedAt,
        command: formatGitCommand(["clean", "-fd", "--", ...untrackedList]),
        exitCode: 0,
        durationMs: Math.max(0, Date.now() - startedAt),
        stdout: untrackedList.map((p) => `Removing ${p}`).join("\n"),
        stderr: "",
        ok: true,
      });
    }
    const total = trackedList.length + untrackedList.length;
    this.notifyNow(workspaceDir, "discard");
    return { message: total === 1 ? `已回退 ${(trackedList[0] ?? untrackedList[0])!}` : `已回退 ${total} 个文件` };
  }

  async applyHunk(
    workspaceDir: string,
    patch: string,
    mode: "stage" | "unstage" | "revert" | "revert-staged",
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    if (mode === "revert-staged") {
      await this.execTracked(
        workspaceDir,
        ctx.repoRoot,
        ["apply", "--unidiff-zero", "--whitespace=nowarn", "--cached", "--reverse", "-"],
        { stdin: patch },
      );
      await this.execTracked(
        workspaceDir,
        ctx.repoRoot,
        ["apply", "--unidiff-zero", "--whitespace=nowarn", "--reverse", "-"],
        { stdin: patch },
      );
      this.notifyNow(workspaceDir, "hunk-revert-staged");
      return { message: "已取消暂存并回退选中代码块" };
    }

    const args = ["apply", "--unidiff-zero", "--whitespace=nowarn"];
    if (mode === "stage") args.push("--cached");
    else if (mode === "unstage") args.push("--cached", "--reverse");
    else args.push("--reverse");
    args.push("-");

    await this.execTracked(workspaceDir, ctx.repoRoot, args, { stdin: patch });
    this.notifyNow(workspaceDir, `hunk-${mode}`);
    return {
      message: mode === "stage" ? "已暂存选中代码块" : mode === "unstage" ? "已取消暂存选中代码块" : "已回退选中代码块",
    };
  }

  async resolveConflict(
    workspaceDir: string,
    path: string,
    strategy: "ours" | "theirs" | "mark-resolved",
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const rel = validateRelativePath(ctx.repoRoot, path);
    if (strategy === "ours") {
      await this.execTracked(workspaceDir, ctx.repoRoot, ["checkout", "--ours", "--", rel]);
    } else if (strategy === "theirs") {
      await this.execTracked(workspaceDir, ctx.repoRoot, ["checkout", "--theirs", "--", rel]);
    }
    await this.execTracked(workspaceDir, ctx.repoRoot, ["add", "--", rel]);
    this.notifyNow(workspaceDir, "resolve");
    return {
      message:
        strategy === "ours"
          ? `已采用当前版本并标记解决：${rel}`
          : strategy === "theirs"
            ? `已采用传入版本并标记解决：${rel}`
            : `已标记冲突解决：${rel}`,
    };
  }

  async commit(
    workspaceDir: string,
    opts: { message: string; amend?: boolean; stageAll?: boolean; push?: boolean; noVerify?: boolean },
  ): Promise<CommitResult> {
    const ctx = await this.requireRepo(workspaceDir);
    const message = opts.message.trim();
    if (!message) throw new Error("提交说明不能为空");

    if (opts.stageAll) {
      await this.execTracked(workspaceDir, ctx.repoRoot, ["add", "-A"]);
    }

    const args = ["commit", "-m", message];
    if (opts.amend) args.push("--amend");
    if (opts.noVerify) args.push("--no-verify");
    await this.execTracked(workspaceDir, ctx.repoRoot, withSkipHooks(args, opts.noVerify));

    const hashRes = await runGit(ctx.repoRoot, ["rev-parse", "--short", "HEAD"], { readonly: true });
    const hash = hashRes.stdout.trim();
    this.notifyNow(workspaceDir, "commit");

    if (!opts.push) {
      return { hash, message: opts.amend ? `已修订提交 ${hash}` : `已提交 ${hash}` };
    }

    try {
      const pushRes = await this.push(workspaceDir, { noVerify: opts.noVerify });
      return {
        hash,
        message: opts.amend ? `已修订提交 ${hash} 并推送` : `已提交 ${hash} 并推送`,
        pushed: true,
        pushMessage: pushRes.message,
      };
    } catch (error) {
      return {
        hash,
        message: `已提交 ${hash}，但推送失败`,
        pushed: false,
        pushMessage: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async fetch(workspaceDir: string, opts: { remote?: string; prune?: boolean } = {}): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const args = ["fetch"];
    if (opts.prune !== false) args.push("--prune");
    if (opts.remote) args.push(validateRefName(opts.remote));
    else args.push("--all");
    await this.execTracked(workspaceDir, ctx.repoRoot, args, { timeoutMs: 60_000 });
    this.notifyNow(workspaceDir, "fetch");
    return { message: opts.remote ? `已获取远端 ${opts.remote}` : "已获取所有远端更新" };
  }

  async pull(workspaceDir: string, opts: { remote?: string; rebase?: boolean; noVerify?: boolean } = {}): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const args = ["pull"];
    if (opts.rebase) args.push("--rebase");
    if (opts.remote) args.push(validateRefName(opts.remote));
    const res = await this.execTracked(workspaceDir, ctx.repoRoot, withSkipHooks(args, opts.noVerify), {
      timeoutMs: 60_000,
      allowNonZero: true,
    });
    this.notifyNow(workspaceDir, "pull");
    if (res.code !== 0) {
      const op = this.detectOperationState(ctx.gitDir);
      if (op === "merging" || op === "rebasing") {
        return { message: "拉取产生合并冲突，请在「变更」中解决后继续。", conflicted: true };
      }
      throw new GitCommandError(cleanGitError(res.stderr, res.stdout, "拉取失败"), res.code, res.stdout, res.stderr);
    }
    const output = res.stdout.trim();
    return { message: output.includes("Already up to date") ? "当前分支已是最新" : "拉取完成" };
  }

  async push(
    workspaceDir: string,
    opts: { remote?: string; branch?: string; setUpstream?: boolean; forceWithLease?: boolean; noVerify?: boolean } = {},
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const status = await this.status(workspaceDir);
    const remote = opts.remote ? validateRefName(opts.remote) : status.remotes[0];
    const branch = opts.branch ? validateRefName(opts.branch) : status.branch;
    const args = ["push"];
    if (opts.forceWithLease) args.push("--force-with-lease");
    if (opts.noVerify) args.push("--no-verify");

    if (opts.setUpstream || (!status.upstream && remote && branch)) {
      if (!remote || !branch) throw new Error("无法确定推送远端或分支");
      args.push("-u", remote, branch);
    } else if (remote && branch) {
      args.push(remote, branch);
    }

    await this.execTracked(workspaceDir, ctx.repoRoot, withSkipHooks(args, opts.noVerify), { timeoutMs: 60_000 });
    this.notifyNow(workspaceDir, "push");
    return {
      message: opts.forceWithLease
        ? `已安全强制推送 ${branch ?? ""}`.trim()
        : `已推送到 ${remote ?? "远端"}${branch ? `/${branch}` : ""}`,
    };
  }

  async checkout(
    workspaceDir: string,
    opts: { ref: string; createBranch?: string; trackRemote?: boolean; noVerify?: boolean },
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const ref = validateRefName(opts.ref);
    const args = ["checkout"];
    if (opts.createBranch) {
      args.push("-b", validateNewBranchName(opts.createBranch));
      if (opts.trackRemote) args.push("--track");
      args.push(ref);
    } else if (opts.trackRemote) {
      args.push("--track", ref);
    } else {
      args.push(ref);
    }
    await this.execTracked(workspaceDir, ctx.repoRoot, withSkipHooks(args, opts.noVerify));
    this.notifyNow(workspaceDir, "checkout");
    return {
      message: opts.createBranch ? `已创建并切换到分支 ${opts.createBranch}` : `已检出 ${ref}`,
    };
  }

  async createBranch(
    workspaceDir: string,
    opts: { name: string; startPoint?: string; checkout?: boolean; noVerify?: boolean },
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const name = validateNewBranchName(opts.name);
    const startPoint = opts.startPoint ? validateRefName(opts.startPoint) : undefined;
    if (opts.checkout !== false) {
      const args = ["checkout", "-b", name];
      if (startPoint) args.push(startPoint);
      await this.execTracked(workspaceDir, ctx.repoRoot, withSkipHooks(args, opts.noVerify));
      this.notifyNow(workspaceDir, "branch-create");
      return { message: `已创建并切换到分支 ${name}` };
    }
    const args = ["branch", name];
    if (startPoint) args.push(startPoint);
    await this.execTracked(workspaceDir, ctx.repoRoot, args);
    this.notifyNow(workspaceDir, "branch-create");
    return { message: `已创建分支 ${name}` };
  }

  async deleteBranch(workspaceDir: string, name: string, force?: boolean): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const valid = validateNewBranchName(name);
    await this.execTracked(workspaceDir, ctx.repoRoot, ["branch", force ? "-D" : "-d", valid]);
    this.notifyNow(workspaceDir, "branch-delete");
    return { message: `已删除分支 ${valid}` };
  }

  async renameBranch(workspaceDir: string, oldName: string, newName: string): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const from = validateNewBranchName(oldName);
    const to = validateNewBranchName(newName);
    await this.execTracked(workspaceDir, ctx.repoRoot, ["branch", "-m", from, to]);
    this.notifyNow(workspaceDir, "branch-rename");
    return { message: `已将分支 ${from} 重命名为 ${to}` };
  }

  async merge(
    workspaceDir: string,
    opts: { sourceRef?: string; noFastForward?: boolean; noVerify?: boolean; action?: "start" | "continue" | "abort" },
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const action = opts.action ?? "start";
    if (action === "abort") {
      await this.execTracked(workspaceDir, ctx.repoRoot, ["merge", "--abort"]);
      this.notifyNow(workspaceDir, "merge-abort");
      return { message: "已中止合并" };
    }
    if (action === "continue") {
      const contArgs = ["commit", "--no-edit"];
      if (opts.noVerify) contArgs.push("--no-verify");
      await this.execTracked(workspaceDir, ctx.repoRoot, withSkipHooks(contArgs, opts.noVerify));
      this.notifyNow(workspaceDir, "merge-continue");
      return { message: "已完成合并提交" };
    }
    if (!opts.sourceRef) throw new Error("请指定要合并的源分支或提交");
    const sourceRef = validateRefName(opts.sourceRef);
    const args = ["merge"];
    if (opts.noFastForward) args.push("--no-ff");
    if (opts.noVerify) args.push("--no-verify");
    args.push(sourceRef);
    const res = await this.execTracked(workspaceDir, ctx.repoRoot, withSkipHooks(args, opts.noVerify), { allowNonZero: true });
    this.notifyNow(workspaceDir, "merge");
    if (res.code !== 0) {
      if (this.detectOperationState(ctx.gitDir) === "merging") {
        return { message: `合并 ${sourceRef} 存在冲突，请在「变更」中解决后完成合并。`, conflicted: true };
      }
      throw new GitCommandError(cleanGitError(res.stderr, res.stdout, "合并失败"), res.code, res.stdout, res.stderr);
    }
    return { message: `已将 ${sourceRef} 合并到当前分支` };
  }

  async rebase(
    workspaceDir: string,
    opts: { ontoRef?: string; noVerify?: boolean; action?: "start" | "continue" | "abort" | "skip" },
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const action = opts.action ?? "start";
    if (action === "abort") {
      await this.execTracked(workspaceDir, ctx.repoRoot, ["rebase", "--abort"]);
      this.notifyNow(workspaceDir, "rebase-abort");
      return { message: "已中止变基" };
    }
    const args =
      action === "continue"
        ? ["-c", "core.editor=true", "rebase", "--continue"]
        : action === "skip"
          ? ["rebase", "--skip"]
          : (() => {
              if (!opts.ontoRef) throw new Error("请指定变基目标分支或提交");
              return ["rebase", validateRefName(opts.ontoRef)];
            })();

    const res = await this.execTracked(workspaceDir, ctx.repoRoot, withSkipHooks(args, opts.noVerify), { allowNonZero: true });
    this.notifyNow(workspaceDir, "rebase");
    if (res.code !== 0) {
      if (this.detectOperationState(ctx.gitDir) === "rebasing") {
        return { message: "变基产生冲突，请解决冲突并暂存后点击「继续变基」。", conflicted: true };
      }
      throw new GitCommandError(cleanGitError(res.stderr, res.stdout, "变基失败"), res.code, res.stdout, res.stderr);
    }
    return {
      message: action === "continue" ? "变基已完成" : action === "skip" ? "已跳过当前变基提交" : `已变基到 ${opts.ontoRef}`,
    };
  }

  async cherryPick(
    workspaceDir: string,
    opts: { hash?: string; noVerify?: boolean; action?: "start" | "continue" | "abort" },
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const action = opts.action ?? "start";
    if (action === "abort") {
      await this.execTracked(workspaceDir, ctx.repoRoot, ["cherry-pick", "--abort"]);
      this.notifyNow(workspaceDir, "cherry-pick-abort");
      return { message: "已中止 Cherry-Pick" };
    }
    const args =
      action === "continue"
        ? ["-c", "core.editor=true", "cherry-pick", "--continue"]
        : (() => {
            if (!opts.hash) throw new Error("请指定要挑选的提交");
            return ["cherry-pick", validateRefName(opts.hash)];
          })();

    const res = await this.execTracked(workspaceDir, ctx.repoRoot, withSkipHooks(args, opts.noVerify), { allowNonZero: true });
    this.notifyNow(workspaceDir, "cherry-pick");
    if (res.code !== 0) {
      if (this.detectOperationState(ctx.gitDir) === "cherry-picking") {
        return { message: "Cherry-Pick 产生冲突，请解决并暂存后继续。", conflicted: true };
      }
      throw new GitCommandError(cleanGitError(res.stderr, res.stdout, "Cherry-Pick 失败"), res.code, res.stdout, res.stderr);
    }
    return { message: action === "continue" ? "已完成 Cherry-Pick" : `已应用提交 ${opts.hash?.slice(0, 8)}` };
  }

  async revertCommit(
    workspaceDir: string,
    opts: { hash?: string; noVerify?: boolean; action?: "start" | "continue" | "abort" },
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const action = opts.action ?? "start";
    if (action === "abort") {
      await this.execTracked(workspaceDir, ctx.repoRoot, ["revert", "--abort"]);
      this.notifyNow(workspaceDir, "revert-abort");
      return { message: "已中止撤销提交" };
    }
    const args =
      action === "continue"
        ? ["-c", "core.editor=true", "revert", "--continue"]
        : (() => {
            if (!opts.hash) throw new Error("请指定要撤销的提交");
            return ["revert", "--no-edit", validateRefName(opts.hash)];
          })();

    const res = await this.execTracked(workspaceDir, ctx.repoRoot, withSkipHooks(args, opts.noVerify), { allowNonZero: true });
    this.notifyNow(workspaceDir, "revert");
    if (res.code !== 0) {
      if (this.detectOperationState(ctx.gitDir) === "reverting") {
        return { message: "撤销提交产生冲突，请解决并暂存后继续。", conflicted: true };
      }
      throw new GitCommandError(cleanGitError(res.stderr, res.stdout, "撤销提交失败"), res.code, res.stdout, res.stderr);
    }
    return { message: action === "continue" ? "已完成撤销提交" : `已生成撤销提交 ${opts.hash?.slice(0, 8)}` };
  }

  async reset(workspaceDir: string, ref: string, mode: "soft" | "mixed" | "hard"): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const target = validateRefName(ref);
    await this.execTracked(workspaceDir, ctx.repoRoot, ["reset", `--${mode}`, target]);
    this.notifyNow(workspaceDir, "reset");
    const label = mode === "soft" ? "Soft" : mode === "mixed" ? "Mixed" : "Hard";
    return { message: `已 ${label} 重置到 ${target.slice(0, 12)}` };
  }

  async stashSave(
    workspaceDir: string,
    opts: { message?: string; includeUntracked?: boolean } = {},
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const args = ["stash", "push"];
    if (opts.includeUntracked) args.push("-u");
    if (opts.message?.trim()) args.push("-m", opts.message.trim());
    const res = await this.execTracked(workspaceDir, ctx.repoRoot, args);
    this.notifyNow(workspaceDir, "stash-save");
    if (res.stdout.includes("No local changes to save")) {
      throw new Error("当前没有可暂存的本地更改");
    }
    return { message: "已将工作区更改保存到暂存区 (Stash)" };
  }

  async stashAction(
    workspaceDir: string,
    ref: string,
    action: "apply" | "pop" | "drop",
  ): Promise<ActionMessage> {
    const ctx = await this.requireRepo(workspaceDir);
    const valid = validateRefName(ref);
    await this.execTracked(workspaceDir, ctx.repoRoot, ["stash", action, valid]);
    this.notifyNow(workspaceDir, `stash-${action}`);
    return {
      message:
        action === "apply"
          ? `已应用暂存 ${valid}`
          : action === "pop"
            ? `已弹出并应用暂存 ${valid}`
            : `已删除暂存 ${valid}`,
    };
  }
}
