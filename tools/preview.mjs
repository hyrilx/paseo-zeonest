import { accessSync, constants, realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEFAULT_PREVIEW_HOME = path.join(homedir(), ".paseo-zeonest-preview");
export const DEFAULT_SERVER_ID = "srv_ac1vmF5PAK5F";
export const DEFAULT_LISTEN = "127.0.0.1:6799";
export const DEFAULT_PREVIEW_URL = `http://${DEFAULT_LISTEN}`;
export const DEFAULT_PLUGIN_ID = "zeonest";
export const DEFAULT_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_WAIT_TIMEOUT_MS = 180 * 1000;
export const DEFAULT_GRACE_MS = 120 * 1000;
export const DEFAULT_HANDOFF_GRACE_MS = 30 * 1000;
export const DEFAULT_POLL_MS = 500;
export const DEFAULT_MUTEX_STALE_MS = 10 * 1000;
export const DEFAULT_ACTIVE_WAITER_STALE_MS = 30 * 1000;
export const EXIT_QUEUED_TIMEOUT = 75;

const STATE_VERSION = 1;
const MAX_HISTORY_ENTRIES = 20;
const FULL_SHA_RE = /^[0-9a-f]{40}$/i;

/**
 * @typedef {{
 *   ownerId: string;
 *   token: string;
 *   label: string;
 *   branch: string | null;
 *   worktree: string;
 *   ref: string | null;
 *   pid: number;
 *   acquiredAt: number;
 *   renewedAt: number;
 *   expiresAt: number;
 * }} PreviewLease
 */

/**
 * @typedef {{
 *   seq: number;
 *   ownerId: string;
 *   label: string;
 *   branch: string | null;
 *   worktree: string;
 *   mode: "waiting" | "grace";
 *   pid: number | null;
 *   enqueuedAt: number;
 *   lastSeenAt: number;
 *   graceUntil: number;
 *   handoffDeadline: number | null;
 * }} PreviewWaiter
 */

/**
 * @typedef {{
 *   version: number;
 *   nextSeq: number;
 *   holder: PreviewLease | null;
 *   queue: PreviewWaiter[];
 *   lastReleasedAt: number | null;
 *   history: Array<{ at: number; event: string; ownerId: string; reason?: string }>;
 * }} PreviewQueueState
 */

/**
 * @param {string} rawPath
 * @param {string} [homeDir]
 * @returns {string}
 */
export function expandHomePath(rawPath, homeDir = homedir()) {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return path.resolve(homeDir);
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.resolve(homeDir, trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

/**
 * @param {string} targetPath
 * @returns {string}
 */
function resolveCanonicalPath(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

/**
 * Refuse targeting the daily ~/.paseo home directory or anything nested inside it.
 * @param {string} rawPreviewHome
 * @param {string} [homeDir]
 * @returns {string}
 */
export function assertSafePreviewHome(rawPreviewHome, homeDir = homedir()) {
  const expanded = expandHomePath(rawPreviewHome, homeDir);
  const canonicalTarget = resolveCanonicalPath(expanded);
  const canonicalDaily = resolveCanonicalPath(path.join(homeDir, ".paseo"));
  const rel = path.relative(canonicalDaily, canonicalTarget);
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
    throw new Error(
      `Refusing to target daily Paseo host (${canonicalDaily}); preview coordinator only operates on an isolated preview home.`,
    );
  }
  return expanded;
}

/**
 * Clone env and remove PASEO_HOME / PASEO_HOST so Paseo CLI never leaks to the daily host.
 * @param {NodeJS.ProcessEnv} [baseEnv]
 * @returns {NodeJS.ProcessEnv}
 */
export function buildSanitizedPaseoEnv(baseEnv = process.env) {
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...baseEnv };
  delete env.PASEO_HOME;
  delete env.PASEO_HOST;
  return env;
}

/**
 * @param {string} cwd
 * @returns {{ worktree: string; branch: string | null }}
 */
function detectGitContext(cwd) {
  try {
    const worktree = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    let branch = null;
    try {
      const rawBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      branch = rawBranch || null;
    } catch {
      branch = null;
    }
    return { worktree: resolveCanonicalPath(worktree || cwd), branch };
  } catch {
    return { worktree: resolveCanonicalPath(cwd), branch: null };
  }
}

/**
 * @param {{ owner?: string; label?: string; env?: NodeJS.ProcessEnv; cwd?: string }} [options]
 */
export function resolveOwnerIdentity(options = {}) {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const git = detectGitContext(cwd);
  const explicitOwner = options.owner?.trim();
  const envOwner = env.ZEONEST_PREVIEW_OWNER?.trim();
  const paseoAgentId = env.PASEO_AGENT_ID?.trim();
  const piSessionId = env.PI_SESSION_ID?.trim();
  const paseoWorkspaceId = env.PASEO_WORKSPACE_ID?.trim();

  const ownerId = explicitOwner
    || envOwner
    || (paseoAgentId ? `paseo-agent:${paseoAgentId}` : "")
    || (piSessionId ? `pi-session:${piSessionId}` : "")
    || (paseoWorkspaceId ? `paseo-workspace:${paseoWorkspaceId}` : "")
    || `worktree:${git.worktree}`;

  const worktreeName = path.basename(git.worktree);
  const defaultLabel = git.branch ? `${git.branch} (${worktreeName})` : worktreeName;
  const label = options.label?.trim() || defaultLabel;

  return {
    ownerId,
    label,
    branch: git.branch,
    worktree: git.worktree,
  };
}

/**
 * @param {number} pid
 * @returns {boolean}
 */
export function defaultIsProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    return code === "EPERM";
  }
}

/**
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
function defaultSleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * @param {string} candidate
 * @returns {boolean}
 */
function isExecutable(candidate) {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string} [homeDir]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
function resolveFallbackPaseoBinary(homeDir = homedir(), env = process.env) {
  const explicit = env.PASEO_CLI?.trim();
  const candidates = process.platform === "win32"
    ? [
      ...(explicit ? [explicit] : []),
      path.join(homeDir, "AppData", "Roaming", "npm", "paseo.cmd"),
      path.join(homeDir, ".local", "bin", "paseo.exe"),
    ]
    : [
      ...(explicit ? [explicit] : []),
      "/opt/homebrew/bin/paseo",
      "/usr/local/bin/paseo",
      path.join(homeDir, ".local", "bin", "paseo"),
      path.join(homeDir, ".npm-global", "bin", "paseo"),
      path.join(homeDir, ".volta", "bin", "paseo"),
      "/Applications/Paseo.app/Contents/Resources/bin/paseo",
    ];
  return candidates.find(isExecutable) ?? null;
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isEnoent(error) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}

/**
 * @param {string} stdout
 * @param {string} stderr
 * @param {string} fallback
 * @returns {string}
 */
function extractCliMessage(stdout, stderr, fallback) {
  const trimmedOut = stdout.trim();
  if (trimmedOut) {
    try {
      const parsed = JSON.parse(trimmedOut);
      if (parsed && typeof parsed === "object") {
        if ("error" in parsed && typeof parsed.error === "string" && parsed.error.trim()) {
          return parsed.error.trim();
        }
        if ("message" in parsed && typeof parsed.message === "string" && parsed.message.trim()) {
          return parsed.message.trim();
        }
      }
    } catch {
      // Fall through to plain text.
    }
  }
  const trimmedErr = stderr.trim();
  if (trimmedErr) return trimmedErr;
  if (trimmedOut) return trimmedOut;
  return fallback;
}

/**
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv; timeoutMs?: number; homeDir?: string }} [options]
 * @returns {Promise<{ stdout: string; stderr: string }>}
 */
async function defaultExecPaseo(args, options = {}) {
  const env = options.env ?? buildSanitizedPaseoEnv(process.env);
  const timeout = options.timeoutMs ?? 120_000;
  const execOpts = { env, timeout, maxBuffer: 4 * 1024 * 1024 };
  const primary = env.PASEO_CLI?.trim() || "paseo";
  try {
    const result = await execFileAsync(primary, args, execOpts);
    return { stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
  } catch (error) {
    if (isEnoent(error)) {
      const fallback = resolveFallbackPaseoBinary(options.homeDir ?? homedir(), env);
      if (fallback && fallback !== primary) {
        try {
          const result = await execFileAsync(fallback, args, execOpts);
          return { stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
        } catch (fallbackError) {
          throw formatExecError("paseo", args, fallbackError);
        }
      }
    }
    throw formatExecError("paseo", args, error);
  }
}

/**
 * @param {string} binary
 * @param {string[]} args
 * @param {unknown} error
 * @returns {Error}
 */
function formatExecError(binary, args, error) {
  if (error && typeof error === "object") {
    const stdout = "stdout" in error ? String(error.stdout ?? "") : "";
    const stderr = "stderr" in error ? String(error.stderr ?? "") : "";
    const fallback = error instanceof Error ? error.message : `${binary} ${args.join(" ")} failed`;
    return new Error(extractCliMessage(stdout, stderr, fallback));
  }
  return new Error(`${binary} ${args.join(" ")} failed`);
}

/**
 * @param {string} ref
 * @param {string} cwd
 * @returns {Promise<string>}
 */
async function defaultResolveGitRef(ref, cwd) {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--verify", `${ref}^{commit}`], {
      cwd,
      timeout: 15_000,
    });
    const sha = String(stdout).trim();
    if (!FULL_SHA_RE.test(sha)) {
      throw new Error(`Resolved ref "${ref}" is not a full 40-char commit SHA: ${sha}`);
    }
    return sha;
  } catch (error) {
    throw formatExecError("git", ["rev-parse", ref], error);
  }
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal }} options
 * @returns {Promise<{ exitCode: number; signal: NodeJS.Signals | null }>}
 */
function defaultSpawnCommand(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: "inherit",
    });
    const onAbort = () => {
      if (!child.killed) {
        child.kill("SIGTERM");
      }
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => {
      options.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code, signal) => {
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ exitCode: code ?? (signal ? 1 : 0), signal });
    });
  });
}

/**
 * @returns {PreviewQueueState}
 */
function emptyState() {
  return {
    version: STATE_VERSION,
    nextSeq: 1,
    holder: null,
    queue: [],
    lastReleasedAt: null,
    history: [],
  };
}

/**
 * @param {PreviewQueueState} state
 * @param {number} at
 * @param {string} event
 * @param {string} ownerId
 * @param {string} [reason]
 */
function pushHistory(state, at, event, ownerId, reason) {
  state.history.push(reason ? { at, event, ownerId, reason } : { at, event, ownerId });
  if (state.history.length > MAX_HISTORY_ENTRIES) {
    state.history.splice(0, state.history.length - MAX_HISTORY_ENTRIES);
  }
}

/**
 * @param {string} pluginOutput
 * @param {string} pluginId
 */
function parsePluginLsEntry(pluginOutput, pluginId) {
  let parsed;
  try {
    parsed = JSON.parse(pluginOutput);
  } catch {
    throw new Error(`Invalid JSON from paseo plugin ls: ${pluginOutput.slice(0, 200)}`);
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && "plugins" in parsed && Array.isArray(parsed.plugins)
      ? parsed.plugins
      : parsed && typeof parsed === "object" && "id" in parsed
        ? [parsed]
        : [];
  const entry = list.find((item) => item && typeof item === "object" && item.id === pluginId);
  if (!entry) {
    throw new Error(`Plugin "${pluginId}" is not installed on preview host.`);
  }
  return entry;
}

/**
 * @param {{
 *   previewHome?: string;
 *   homeDir?: string;
 *   expectedServerId?: string;
 *   expectedListen?: string;
 *   pluginId?: string;
 *   ttlMs?: number;
 *   waitTimeoutMs?: number;
 *   graceMs?: number;
 *   handoffGraceMs?: number;
 *   pollMs?: number;
 *   mutexStaleMs?: number;
 *   mutexDeadPidDelayMs?: number;
 *   activeWaiterStaleMs?: number;
 *   pid?: number;
 *   now?: () => number;
 *   sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
 *   isProcessAlive?: (pid: number) => boolean;
 *   execPaseo?: (args: string[], options?: { env?: NodeJS.ProcessEnv; timeoutMs?: number; homeDir?: string }) => Promise<{ stdout: string; stderr: string }>;
 *   resolveGitRef?: (ref: string, cwd: string) => Promise<string>;
 *   spawnCommand?: (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal }) => Promise<{ exitCode: number; signal: NodeJS.Signals | null }>;
 *   onWaitTick?: (info: { position: number; queueLength: number; holder: PreviewLease | null; elapsedMs: number }) => void;
 * }} [options]
 */
export function createPreviewCoordinator(options = {}) {
  const homeDir = options.homeDir ?? homedir();
  const previewHome = assertSafePreviewHome(options.previewHome ?? DEFAULT_PREVIEW_HOME, homeDir);
  const expectedServerId = options.expectedServerId ?? DEFAULT_SERVER_ID;
  const expectedListen = options.expectedListen ?? DEFAULT_LISTEN;
  const previewUrl = expectedListen.startsWith("http://") || expectedListen.startsWith("https://")
    ? expectedListen
    : `http://${expectedListen}`;
  const settingsUrl = expectedServerId
    ? `${previewUrl}/settings/hosts/${expectedServerId}/plugins/${options.pluginId ?? DEFAULT_PLUGIN_ID}`
    : previewUrl;
  const pluginId = options.pluginId ?? DEFAULT_PLUGIN_ID;
  const defaultTtlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const defaultWaitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const defaultGraceMs = options.graceMs ?? DEFAULT_GRACE_MS;
  const defaultHandoffGraceMs = options.handoffGraceMs ?? DEFAULT_HANDOFF_GRACE_MS;
  const defaultPollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const mutexStaleMs = options.mutexStaleMs ?? DEFAULT_MUTEX_STALE_MS;
  const mutexDeadPidDelayMs = options.mutexDeadPidDelayMs ?? 500;
  const activeWaiterStaleMs = options.activeWaiterStaleMs ?? DEFAULT_ACTIVE_WAITER_STALE_MS;
  const selfPid = options.pid ?? process.pid;
  const nowFn = options.now ?? (() => Date.now());
  const sleepFn = options.sleep ?? defaultSleep;
  const isProcessAlive = options.isProcessAlive ?? defaultIsProcessAlive;
  const execPaseo = options.execPaseo ?? defaultExecPaseo;
  const resolveGitRef = options.resolveGitRef ?? defaultResolveGitRef;
  const spawnCommand = options.spawnCommand ?? defaultSpawnCommand;

  const queueDir = path.join(previewHome, "zeonest-preview-queue");
  const mutexDir = path.join(queueDir, ".mutex");
  const statePath = path.join(queueDir, "state.json");

  /**
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async function withStateLock(fn) {
    await mkdir(queueDir, { recursive: true, mode: 0o700 });
    const nonce = randomUUID();
    const deadline = Date.now() + 15_000;

    while (true) {
      try {
        await mkdir(mutexDir, { mode: 0o700 });
        try {
          await writeFile(
            path.join(mutexDir, "owner.json"),
            JSON.stringify({ pid: selfPid, nonce, createdAt: Date.now() }),
            { mode: 0o600 },
          );
        } catch {
          // Best-effort metadata for stale-lock inspection.
        }
        try {
          return await fn();
        } finally {
          try {
            const raw = await readFile(path.join(mutexDir, "owner.json"), "utf8");
            const owner = JSON.parse(raw);
            if (owner?.nonce === nonce) {
              await rm(path.join(mutexDir, "owner.json"), { force: true });
              await rmdir(mutexDir);
            }
          } catch {
            try {
              await rm(mutexDir, { recursive: true, force: true });
            } catch {
              // Already cleaned up.
            }
          }
        }
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : null;
        if (code !== "EEXIST") throw error;

        let shouldReclaim = false;
        try {
          const info = await stat(mutexDir);
          const ageMs = Math.max(0, Date.now() - info.mtimeMs);
          if (ageMs >= mutexStaleMs) {
            shouldReclaim = true;
          } else if (ageMs >= mutexDeadPidDelayMs) {
            try {
              const owner = JSON.parse(await readFile(path.join(mutexDir, "owner.json"), "utf8"));
              if (owner && typeof owner.pid === "number" && !isProcessAlive(owner.pid)) {
                shouldReclaim = true;
              }
            } catch {
              // Owner metadata not written yet or unreadable; wait until stale threshold.
            }
          }
        } catch {
          // Lock vanished between EEXIST and stat; immediately retry.
          continue;
        }

        if (shouldReclaim) {
          const reclaimPath = path.join(queueDir, `.mutex.reclaim.${selfPid}.${randomUUID()}`);
          try {
            await rename(mutexDir, reclaimPath);
            await rm(reclaimPath, { recursive: true, force: true });
            continue;
          } catch {
            // Another process reclaimed or released it first.
          }
        }

        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for preview queue state lock at ${mutexDir}`);
        }
        await defaultSleep(10 + Math.floor(Math.random() * 20));
      }
    }
  }

  /**
   * @returns {Promise<PreviewQueueState>}
   */
  async function readStateUnlocked() {
    try {
      const raw = await readFile(statePath, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return emptyState();
      return {
        version: STATE_VERSION,
        nextSeq: typeof parsed.nextSeq === "number" && parsed.nextSeq >= 1 ? parsed.nextSeq : 1,
        holder: parsed.holder && typeof parsed.holder === "object" ? parsed.holder : null,
        queue: Array.isArray(parsed.queue) ? parsed.queue : [],
        lastReleasedAt: typeof parsed.lastReleasedAt === "number" ? parsed.lastReleasedAt : null,
        history: Array.isArray(parsed.history) ? parsed.history : [],
      };
    } catch (error) {
      if (isEnoent(error)) return emptyState();
      throw error;
    }
  }

  /**
   * @param {PreviewQueueState} state
   */
  async function writeStateUnlocked(state) {
    const tmpPath = path.join(queueDir, `state.${selfPid}.${randomUUID()}.tmp`);
    await writeFile(tmpPath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
    await rename(tmpPath, statePath);
  }

  /**
   * Prune expired holder, dead/stale waiting processes, and expired grace/handoff seats.
   * @param {PreviewQueueState} state
   * @param {number} now
   * @param {number} handoffGraceMs
   * @returns {boolean} true if state changed
   */
  function pruneState(state, now, handoffGraceMs) {
    let changed = false;

    if (state.holder && now >= state.holder.expiresAt) {
      pushHistory(state, now, "expired", state.holder.ownerId, "ttl-expired");
      state.lastReleasedAt = Math.min(now, state.holder.expiresAt);
      state.holder = null;
      changed = true;
    }

    const sortedQueue = [...state.queue].sort((a, b) => a.seq - b.seq);
    /** @type {PreviewWaiter[]} */
    const aliveQueue = [];
    for (const waiter of sortedQueue) {
      if (waiter.mode === "waiting") {
        const pidDead = waiter.pid !== null && !isProcessAlive(waiter.pid);
        const heartbeatStale = (now - waiter.lastSeenAt) > activeWaiterStaleMs;
        if (pidDead || heartbeatStale) {
          pushHistory(state, now, "pruned", waiter.ownerId, pidDead ? "dead-waiter" : "stale-waiter");
          changed = true;
          continue;
        }
      } else {
        if (now >= waiter.graceUntil) {
          pushHistory(state, now, "expired", waiter.ownerId, "grace-expired");
          changed = true;
          continue;
        }
      }
      aliveQueue.push(waiter);
    }

    if (aliveQueue.length !== state.queue.length) {
      changed = true;
    }
    state.queue = aliveQueue;

    if (!state.holder) {
      while (state.queue.length > 0 && state.queue[0]?.mode === "grace") {
        const head = state.queue[0];
        if (head.handoffDeadline == null) {
          head.handoffDeadline = Math.min(head.graceUntil, now + handoffGraceMs);
          changed = true;
        }
        if (now >= head.handoffDeadline) {
          state.queue.shift();
          pushHistory(state, now, "handoff-expired", head.ownerId, "unclaimed-handoff");
          changed = true;
          continue;
        }
        break;
      }
    } else {
      for (const waiter of state.queue) {
        if (waiter.handoffDeadline != null) {
          waiter.handoffDeadline = null;
          changed = true;
        }
      }
    }

    return changed;
  }

  /**
   * @param {string[]} args
   * @param {number} [timeoutMs]
   */
  async function runPaseo(args, timeoutMs) {
    return execPaseo(args, {
      env: buildSanitizedPaseoEnv(process.env),
      timeoutMs,
      homeDir,
    });
  }

  async function checkDaemon() {
    assertSafePreviewHome(previewHome, homeDir);
    const { stdout } = await runPaseo(["daemon", "status", "--home", previewHome, "--json"], 15_000);
    let parsed;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      throw new Error(`Invalid JSON from paseo daemon status: ${stdout.slice(0, 200)}`);
    }
    const localDaemon = typeof parsed?.localDaemon === "string" ? parsed.localDaemon : "unknown";
    const connectedDaemon = typeof parsed?.connectedDaemon === "string" ? parsed.connectedDaemon : "unknown";
    if (localDaemon !== "running" && connectedDaemon !== "reachable") {
      throw new Error(
        `Preview daemon at ${previewHome} is not running (localDaemon=${localDaemon}, connectedDaemon=${connectedDaemon}). Never fall back to ~/.paseo; for an existing preview instance, verify server-id/config/sources and recover under lease via zeonest-preview, otherwise stop and report blocker.`,
      );
    }
    if (localDaemon === "stopped" || connectedDaemon === "unreachable") {
      throw new Error(
        `Preview daemon at ${previewHome} is unreachable (localDaemon=${localDaemon}, connectedDaemon=${connectedDaemon}). Never fall back to ~/.paseo; for an existing preview instance, verify server-id/config/sources and recover under lease via zeonest-preview, otherwise stop and report blocker.`,
      );
    }
    if (expectedServerId && parsed?.serverId !== expectedServerId) {
      throw new Error(
        `Preview daemon serverId mismatch at ${previewHome}: expected ${expectedServerId}, got ${String(parsed?.serverId ?? "unknown")}.`,
      );
    }
    if (expectedListen && parsed?.listen !== expectedListen) {
      throw new Error(
        `Preview daemon listen address mismatch at ${previewHome}: expected ${expectedListen}, got ${String(parsed?.listen ?? "unknown")}.`,
      );
    }
    return {
      home: previewHome,
      serverId: String(parsed.serverId ?? ""),
      listen: String(parsed.listen ?? ""),
      daemonVersion: String(parsed.daemonVersion ?? ""),
      pid: typeof parsed.pid === "number" ? parsed.pid : null,
      workerPid: typeof parsed.workerPid === "number" ? parsed.workerPid : null,
    };
  }

  /**
   * @param {{ checkDaemon?: boolean; ownerId?: string | null; handoffGraceMs?: number }} [opts]
   */
  async function status(opts = {}) {
    const handoffGraceMs = opts.handoffGraceMs ?? defaultHandoffGraceMs;
    const now = nowFn();
    const state = await withStateLock(async () => {
      const current = await readStateUnlocked();
      if (pruneState(current, now, handoffGraceMs)) {
        await writeStateUnlocked(current);
      }
      return current;
    });
    const daemon = opts.checkDaemon ? await checkDaemon() : null;
    const ownerId = opts.ownerId ?? null;
    const isHolder = Boolean(ownerId && state.holder?.ownerId === ownerId);
    const queuePosition = ownerId
      ? state.queue.findIndex((item) => item.ownerId === ownerId) + 1
      : 0;
    return {
      previewHome,
      previewUrl,
      settingsUrl,
      expectedServerId,
      now,
      holder: state.holder,
      holderRemainingMs: state.holder ? Math.max(0, state.holder.expiresAt - now) : 0,
      queue: state.queue,
      queueLength: state.queue.length,
      isHolder,
      queuePosition: queuePosition > 0 ? queuePosition : null,
      daemon,
      history: state.history,
    };
  }

  /**
   * @param {{
   *   ownerId: string;
   *   token?: string;
   *   ttlMs?: number;
   *   handoffGraceMs?: number;
   * }} opts
   */
  async function renew(opts) {
    const ttlMs = opts.ttlMs ?? defaultTtlMs;
    const handoffGraceMs = opts.handoffGraceMs ?? defaultHandoffGraceMs;
    return withStateLock(async () => {
      const now = nowFn();
      const state = await readStateUnlocked();
      pruneState(state, now, handoffGraceMs);
      if (!state.holder) {
        await writeStateUnlocked(state);
        throw new Error("No active preview lease to renew. Run `npm run preview -- acquire` first.");
      }
      if (state.holder.ownerId !== opts.ownerId) {
        throw new Error(
          `Preview lease is held by ${state.holder.ownerId} (${state.holder.label}), not ${opts.ownerId}.`,
        );
      }
      if (opts.token && state.holder.token !== opts.token) {
        throw new Error("Preview lease token mismatch; refusing to renew stale lease.");
      }
      state.holder.renewedAt = now;
      state.holder.expiresAt = now + ttlMs;
      state.holder.pid = selfPid;
      await writeStateUnlocked(state);
      return {
        status: "renewed",
        lease: state.holder,
        previewUrl,
        settingsUrl,
      };
    });
  }

  /**
   * @param {{ ownerId: string; handoffGraceMs?: number }} opts
   */
  async function cancel(opts) {
    const handoffGraceMs = opts.handoffGraceMs ?? defaultHandoffGraceMs;
    return withStateLock(async () => {
      const now = nowFn();
      const state = await readStateUnlocked();
      pruneState(state, now, handoffGraceMs);
      const before = state.queue.length;
      state.queue = state.queue.filter((item) => item.ownerId !== opts.ownerId);
      const removed = state.queue.length !== before;
      if (removed) {
        pushHistory(state, now, "canceled", opts.ownerId, "waiter-canceled");
      }
      await writeStateUnlocked(state);
      return {
        status: "canceled",
        removed,
        queueLength: state.queue.length,
      };
    });
  }

  /**
   * @param {{
   *   ownerId: string;
   *   token?: string;
   *   force?: boolean;
   *   reason?: string;
   *   handoffGraceMs?: number;
   * }} opts
   */
  async function release(opts) {
    const handoffGraceMs = opts.handoffGraceMs ?? defaultHandoffGraceMs;
    return withStateLock(async () => {
      const now = nowFn();
      const state = await readStateUnlocked();
      pruneState(state, now, handoffGraceMs);

      const prevQueueLen = state.queue.length;
      state.queue = state.queue.filter((item) => item.ownerId !== opts.ownerId);
      const removedWaiter = state.queue.length !== prevQueueLen;

      if (!state.holder) {
        if (removedWaiter) {
          pushHistory(state, now, "canceled", opts.ownerId, "released-waiter");
        }
        await writeStateUnlocked(state);
        return {
          status: "idle",
          released: null,
          removedWaiter,
          nextWaiter: state.queue[0] ?? null,
        };
      }

      if (!opts.force) {
        if (state.holder.ownerId !== opts.ownerId) {
          throw new Error(
            `Cannot release preview lease held by ${state.holder.ownerId} (${state.holder.label}); pass --force only for operator break-glass recovery.`,
          );
        }
        if (opts.token && state.holder.token !== opts.token) {
          throw new Error("Preview lease token mismatch; refusing to release another lease.");
        }
      }

      const released = state.holder;
      state.holder = null;
      state.lastReleasedAt = now;
      pushHistory(
        state,
        now,
        opts.force ? "force-released" : "released",
        released.ownerId,
        opts.reason ?? (opts.force ? `forced-by:${opts.ownerId}` : "released"),
      );
      // Immediately compute handoff deadline if next head is currently in grace mode.
      pruneState(state, now, handoffGraceMs);
      await writeStateUnlocked(state);
      return {
        status: "released",
        released,
        removedWaiter,
        nextWaiter: state.queue[0] ?? null,
      };
    });
  }

  /**
   * @param {{
   *   ownerId: string;
   *   token?: string;
   *   ref?: string;
   *   cwd?: string;
   *   ttlMs?: number;
   *   handoffGraceMs?: number;
   * }} opts
   */
  async function deploy(opts) {
    const ttlMs = opts.ttlMs ?? defaultTtlMs;
    const handoffGraceMs = opts.handoffGraceMs ?? defaultHandoffGraceMs;
    const cwd = opts.cwd ?? process.cwd();
    const rawRef = opts.ref?.trim() || "HEAD";
    const targetSha = FULL_SHA_RE.test(rawRef) ? rawRef : await resolveGitRef(rawRef, cwd);

    // Verify ownership and refresh lease before running potentially slow build/update.
    const activeLease = await withStateLock(async () => {
      const now = nowFn();
      const state = await readStateUnlocked();
      pruneState(state, now, handoffGraceMs);
      if (!state.holder) {
        await writeStateUnlocked(state);
        throw new Error(
          "Preview lease is not held. Run `npm run preview -- acquire --deploy` before updating the preview host.",
        );
      }
      if (state.holder.ownerId !== opts.ownerId) {
        throw new Error(
          `Preview lease is currently held by ${state.holder.ownerId} (${state.holder.label}). Run \`npm run preview -- acquire --deploy\` to wait in the FIFO queue.`,
        );
      }
      if (opts.token && state.holder.token !== opts.token) {
        throw new Error("Preview lease token mismatch; refusing to deploy.");
      }
      state.holder.renewedAt = now;
      state.holder.expiresAt = now + ttlMs;
      state.holder.pid = selfPid;
      await writeStateUnlocked(state);
      return { ...state.holder };
    });

    const daemon = await checkDaemon();

    const preLs = await runPaseo(["plugin", "ls", pluginId, "--home", previewHome, "--json"], 20_000);
    const existingPlugin = parsePluginLsEntry(preLs.stdout, pluginId);
    const identity = existingPlugin?.installation?.identity;
    const remote = typeof identity?.remote === "string" ? identity.remote : "";
    if (identity?.kind !== "git" || !remote.startsWith("file://")) {
      throw new Error(
        `Preview plugin "${pluginId}" is not installed from a local Git source (kind=${String(identity?.kind ?? "unknown")}, remote=${remote || "none"}). Stop and report blocker.`,
      );
    }

    await runPaseo(["plugin", "update", pluginId, "--ref", targetSha, "--home", previewHome, "--json"], 300_000);

    const postLs = await runPaseo(["plugin", "ls", pluginId, "--home", previewHome, "--json"], 20_000);
    const updatedPlugin = parsePluginLsEntry(postLs.stdout, pluginId);
    const actualRev = updatedPlugin?.installation?.currentRevision;
    if (updatedPlugin?.status !== "running" || actualRev !== targetSha) {
      throw new Error(
        `Preview deploy verification failed: expected status="running" and revision=${targetSha}, got status=${String(updatedPlugin?.status)} revision=${String(actualRev)}.`,
      );
    }

    const updatedLease = await withStateLock(async () => {
      const now = nowFn();
      const state = await readStateUnlocked();
      pruneState(state, now, handoffGraceMs);
      if (!state.holder || state.holder.token !== activeLease.token) {
        throw new Error("Preview lease expired or was reassigned during deploy.");
      }
      state.holder.ref = targetSha;
      state.holder.renewedAt = now;
      state.holder.expiresAt = now + ttlMs;
      await writeStateUnlocked(state);
      return state.holder;
    });

    return {
      status: "deployed",
      ref: targetSha,
      plugin: updatedPlugin,
      daemon,
      lease: updatedLease,
      previewHome,
      previewUrl,
      settingsUrl,
    };
  }

  /**
   * @param {{
   *   ownerId: string;
   *   label?: string;
   *   branch?: string | null;
   *   worktree?: string;
   *   ttlMs?: number;
   *   waitTimeoutMs?: number;
   *   graceMs?: number;
   *   handoffGraceMs?: number;
   *   pollMs?: number;
   *   ref?: string;
   *   deploy?: boolean;
   *   checkDaemon?: boolean;
   *   keepOnError?: boolean;
   *   signal?: AbortSignal;
   * }} opts
   */
  async function acquire(opts) {
    assertSafePreviewHome(previewHome, homeDir);
    const ttlMs = opts.ttlMs ?? defaultTtlMs;
    const waitTimeoutMs = opts.waitTimeoutMs ?? defaultWaitTimeoutMs;
    const graceMs = opts.graceMs ?? defaultGraceMs;
    const handoffGraceMs = opts.handoffGraceMs ?? defaultHandoffGraceMs;
    const pollMs = opts.pollMs ?? defaultPollMs;
    const shouldDeploy = Boolean(opts.deploy || opts.ref);
    const shouldCheckDaemon = opts.checkDaemon ?? true;
    const label = opts.label || opts.ownerId;
    const branch = opts.branch ?? null;
    const worktree = opts.worktree ?? process.cwd();

    if (shouldCheckDaemon || shouldDeploy) {
      await checkDaemon();
    }
    let resolvedRef = null;
    if (shouldDeploy) {
      const rawRef = opts.ref?.trim() || "HEAD";
      resolvedRef = FULL_SHA_RE.test(rawRef) ? rawRef : await resolveGitRef(rawRef, worktree);
    }

    const startedAt = nowFn();
    let lastNotifiedPosition = -1;
    let lastNotifiedHolder = "";

    /** @type {{ reentrant: boolean; lease: PreviewLease } | null} */
    let acquired = null;

    while (!acquired) {
      const step = await withStateLock(async () => {
        const now = nowFn();
        const state = await readStateUnlocked();
        pruneState(state, now, handoffGraceMs);

        // Re-entrant acquire for current holder.
        if (state.holder && state.holder.ownerId === opts.ownerId) {
          state.holder.renewedAt = now;
          state.holder.expiresAt = now + ttlMs;
          state.holder.pid = selfPid;
          state.holder.label = label;
          state.holder.branch = branch;
          state.holder.worktree = worktree;
          state.queue = state.queue.filter((item) => item.ownerId !== opts.ownerId);
          await writeStateUnlocked(state);
          return { kind: /** @type {const} */ ("acquired"), reentrant: true, lease: state.holder };
        }

        // Free lock: claim immediately if queue is empty or we are the FIFO head.
        const canClaim = !state.holder
          && (state.queue.length === 0 || state.queue[0]?.ownerId === opts.ownerId);

        if (canClaim) {
          state.queue = state.queue.filter((item) => item.ownerId !== opts.ownerId);
          /** @type {PreviewLease} */
          const lease = {
            ownerId: opts.ownerId,
            token: randomUUID(),
            label,
            branch,
            worktree,
            ref: null,
            pid: selfPid,
            acquiredAt: now,
            renewedAt: now,
            expiresAt: now + ttlMs,
          };
          state.holder = lease;
          state.lastReleasedAt = null;
          for (const waiter of state.queue) {
            waiter.handoffDeadline = null;
          }
          pushHistory(state, now, "acquired", opts.ownerId);
          await writeStateUnlocked(state);
          return { kind: /** @type {const} */ ("acquired"), reentrant: false, lease };
        }

        // Busy: upsert our FIFO waiter entry while preserving original seq.
        let waiter = state.queue.find((item) => item.ownerId === opts.ownerId);
        if (!waiter) {
          waiter = {
            seq: state.nextSeq++,
            ownerId: opts.ownerId,
            label,
            branch,
            worktree,
            mode: "waiting",
            pid: selfPid,
            enqueuedAt: now,
            lastSeenAt: now,
            graceUntil: now + graceMs,
            handoffDeadline: null,
          };
          state.queue.push(waiter);
        } else {
          waiter.label = label;
          waiter.branch = branch;
          waiter.worktree = worktree;
          waiter.mode = "waiting";
          waiter.pid = selfPid;
          waiter.lastSeenAt = now;
          waiter.graceUntil = Math.max(waiter.graceUntil, now + graceMs);
          waiter.handoffDeadline = null;
        }
        state.queue.sort((a, b) => a.seq - b.seq);
        const position = state.queue.findIndex((item) => item.ownerId === opts.ownerId) + 1;
        await writeStateUnlocked(state);
        return {
          kind: /** @type {const} */ ("waiting"),
          position,
          queueLength: state.queue.length,
          holder: state.holder,
          now,
        };
      });

      if (step.kind === "acquired") {
        acquired = { reentrant: step.reentrant, lease: step.lease };
        break;
      }

      const elapsedMs = Math.max(0, step.now - startedAt);
      const holderId = step.holder?.ownerId ?? "";
      if (
        options.onWaitTick
        && (step.position !== lastNotifiedPosition || holderId !== lastNotifiedHolder)
      ) {
        lastNotifiedPosition = step.position;
        lastNotifiedHolder = holderId;
        options.onWaitTick({
          position: step.position,
          queueLength: step.queueLength,
          holder: step.holder,
          elapsedMs,
        });
      }

      const remainingWaitMs = waitTimeoutMs - elapsedMs;
      if (opts.signal?.aborted || remainingWaitMs <= 0) {
        const abortReason = opts.signal?.aborted ? String(opts.signal.reason ?? "ABORT") : "TIMEOUT";
        if (abortReason === "SIGINT") {
          await cancel({ ownerId: opts.ownerId, handoffGraceMs });
          return {
            status: /** @type {const} */ ("canceled"),
            exitCode: 130,
            ownerId: opts.ownerId,
            waitedMs: elapsedMs,
          };
        }

        // Preserve FIFO seat in grace mode so agent can seamlessly resume on next turn!
        const preserved = await withStateLock(async () => {
          const now = nowFn();
          const state = await readStateUnlocked();
          pruneState(state, now, handoffGraceMs);
          const waiter = state.queue.find((item) => item.ownerId === opts.ownerId);
          if (waiter) {
            waiter.mode = "grace";
            waiter.pid = null;
            waiter.lastSeenAt = now;
            waiter.graceUntil = now + graceMs;
            if (!state.holder && state.queue[0]?.ownerId === opts.ownerId) {
              waiter.handoffDeadline = Math.min(waiter.graceUntil, now + handoffGraceMs);
            }
          }
          await writeStateUnlocked(state);
          const position = state.queue.findIndex((item) => item.ownerId === opts.ownerId) + 1;
          return {
            position: position > 0 ? position : step.position,
            queueLength: state.queue.length,
            holder: state.holder,
            graceUntil: waiter?.graceUntil ?? (now + graceMs),
          };
        });

        return {
          status: /** @type {const} */ ("queued"),
          exitCode: EXIT_QUEUED_TIMEOUT,
          reason: abortReason,
          ownerId: opts.ownerId,
          position: preserved.position,
          queueLength: preserved.queueLength,
          holder: preserved.holder,
          graceUntil: preserved.graceUntil,
          graceMs,
          waitedMs: elapsedMs,
          previewHome,
          previewUrl,
        };
      }

      await sleepFn(Math.min(pollMs, remainingWaitMs), opts.signal);
    }

    let deployment = null;
    if (shouldDeploy) {
      try {
        deployment = await deploy({
          ownerId: opts.ownerId,
          token: acquired.lease.token,
          ref: resolvedRef ?? opts.ref ?? "HEAD",
          cwd: worktree,
          ttlMs,
          handoffGraceMs,
        });
        acquired.lease = deployment.lease;
      } catch (error) {
        if (!acquired.reentrant && !opts.keepOnError) {
          try {
            await release({
              ownerId: opts.ownerId,
              token: acquired.lease.token,
              reason: "deploy-failed",
              handoffGraceMs,
            });
          } catch {
            // Preserve original deploy error.
          }
        }
        throw error;
      }
    }

    return {
      status: /** @type {const} */ ("acquired"),
      exitCode: 0,
      reentrant: acquired.reentrant,
      lease: acquired.lease,
      deployment,
      waitedMs: Math.max(0, nowFn() - startedAt),
      previewHome,
      previewUrl,
      settingsUrl,
      expectedServerId,
    };
  }

  /**
   * @param {{ ownerId?: string | null }} [opts]
   */
  async function ls(opts = {}) {
    const daemon = await checkDaemon();
    const { stdout } = await runPaseo(["plugin", "ls", pluginId, "--home", previewHome, "--json"], 20_000);
    const plugin = parsePluginLsEntry(stdout, pluginId);
    if (opts.ownerId) {
      try {
        await renew({ ownerId: opts.ownerId });
      } catch {
        // Non-holder read-only ls is allowed without holding lease.
      }
    }
    return { status: "ok", daemon, plugin, previewHome, previewUrl, settingsUrl };
  }

  /**
   * @param {{ ownerId?: string | null; extraArgs?: string[] }} [opts]
   */
  async function logs(opts = {}) {
    await checkDaemon();
    const result = await runPaseo(
      ["plugin", "logs", pluginId, "--home", previewHome, ...(opts.extraArgs ?? [])],
      20_000,
    );
    if (opts.ownerId) {
      try {
        await renew({ ownerId: opts.ownerId });
      } catch {
        // Non-holder read-only logs is allowed without holding lease.
      }
    }
    return result;
  }

  /**
   * One-shot wrapper: acquire (FIFO queue) -> auto-heartbeat -> optional deploy -> run cmd -> guaranteed release.
   * @param {{
   *   ownerId: string;
   *   label?: string;
   *   branch?: string | null;
   *   worktree?: string;
   *   command: string;
   *   args?: string[];
   *   ref?: string;
   *   deploy?: boolean;
   *   ttlMs?: number;
   *   waitTimeoutMs?: number;
   *   graceMs?: number;
   *   handoffGraceMs?: number;
   *   pollMs?: number;
   *   checkDaemon?: boolean;
   *   signal?: AbortSignal;
   * }} opts
   */
  async function run(opts) {
    const ttlMs = opts.ttlMs ?? defaultTtlMs;
    const acquired = await acquire({
      ownerId: opts.ownerId,
      label: opts.label,
      branch: opts.branch,
      worktree: opts.worktree,
      ttlMs,
      waitTimeoutMs: opts.waitTimeoutMs,
      graceMs: opts.graceMs,
      handoffGraceMs: opts.handoffGraceMs,
      pollMs: opts.pollMs,
      ref: opts.ref,
      deploy: opts.deploy,
      checkDaemon: opts.checkDaemon,
      signal: opts.signal,
    });
    if (acquired.status !== "acquired") {
      return acquired;
    }

    const lease = acquired.lease;
    const renewIntervalMs = Math.max(1_000, Math.floor(ttlMs / 3));
    const timer = setInterval(() => {
      renew({ ownerId: opts.ownerId, token: lease.token, ttlMs }).catch(() => {
        // Best-effort heartbeat; next explicit check will report if lost.
      });
    }, renewIntervalMs);
    timer.unref?.();

    try {
      const childEnv = {
        ...buildSanitizedPaseoEnv(process.env),
        ZEONEST_PREVIEW_HOME: previewHome,
        ZEONEST_PREVIEW_URL: previewUrl,
        ZEONEST_PREVIEW_SETTINGS_URL: settingsUrl,
        ZEONEST_PREVIEW_SERVER_ID: expectedServerId,
        ZEONEST_PREVIEW_OWNER: opts.ownerId,
        ZEONEST_PREVIEW_TOKEN: lease.token,
      };
      const outcome = await spawnCommand(opts.command, opts.args ?? [], {
        cwd: opts.worktree ?? process.cwd(),
        env: childEnv,
        signal: opts.signal,
      });
      return {
        status: /** @type {const} */ ("completed"),
        exitCode: outcome.exitCode,
        signal: outcome.signal,
        lease,
        deployment: acquired.deployment,
      };
    } finally {
      clearInterval(timer);
      if (!acquired.reentrant) {
        try {
          await release({
            ownerId: opts.ownerId,
            token: lease.token,
            reason: "run-complete",
            handoffGraceMs: opts.handoffGraceMs,
          });
        } catch {
          // Ignore if lease already expired or force-released.
        }
      }
    }
  }

  return {
    previewHome,
    previewUrl,
    settingsUrl,
    queueDir,
    checkDaemon,
    status,
    acquire,
    renew,
    release,
    cancel,
    deploy,
    ls,
    logs,
    run,
  };
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem === 0 ? `${min}m` : `${min}m${rem}s`;
}

function parseSecondsFlag(raw, fallbackMs, flagName) {
  if (raw === undefined) return fallbackMs;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid --${flagName} value: ${raw}`);
  }
  return Math.round(num * 1000);
}

function parseMsFlag(raw, fallbackMs, flagName) {
  if (raw === undefined) return fallbackMs;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid --${flagName} value: ${raw}`);
  }
  return Math.round(num);
}

function printHelp() {
  console.log([
    "Zeonest 独立预览宿主互斥队列调度器（tools/preview.mjs）",
    "",
    "用法：npm run preview -- <command> [options]",
    "",
    "命令：",
    "  acquire [--deploy | --ref <sha|HEAD>] [--ttl <秒>] [--wait-timeout <秒>] [--grace <秒>] [--json]",
    "      排队获取预览宿主互斥租约（默认阻塞等待 180s，超时/SIGTERM 保留队位 120s 并返回退出码 75）。",
    "      附加 --deploy 或 --ref 时，拿到锁后立即核对 serverId 并部署更新 zeonest。",
    "  deploy [--ref <sha|HEAD>] [--ttl <秒>] [--json]",
    "      部署指定提交到预览宿主（要求当前调用方已持有有效租约，自动续期）。",
    "  renew [--ttl <秒>] [--json]",
    "      延长当前持有租约的有效期（默认 600s）。",
    "  release [--force] [--reason <说明>] [--json]",
    "      释放当前租约并立即轮转给队首等待者（也会清理自身排队记录）。",
    "  cancel [--json]",
    "      仅取消自身排队，不影响当前持锁者。",
    "  status [--check-daemon] [--json]",
    "      查看当前持锁者、剩余租期与 FIFO 队列状态。",
    "  ls [--json]",
    "      核对预览宿主身份并查询 zeonest 运行状态（持锁调用时自动续期）。",
    "  logs [-- <paseo logs 附加参数>]",
    "      核对预览宿主身份并输出 zeonest 插件日志（持锁调用时自动续期）。",
    "  run [--deploy | --ref <sha|HEAD>] [选项] -- <command> [args...]",
    "      原子执行：FIFO 排队抢锁 → 自动心跳续期 → 可选部署 → 执行命令 → 无论成败保证释放。",
    "",
    "常用全局选项：",
    `  --home <dir>            预览宿主目录（默认 ${DEFAULT_PREVIEW_HOME}，严格拒绝 ~/.paseo）`,
    `  --server-id <id>        预期 serverId（默认 ${DEFAULT_SERVER_ID}）`,
    `  --listen <host:port>    预期监听地址（默认 ${DEFAULT_LISTEN}）`,
    "  --owner <id>            显式指定调用方身份（默认自动取 PASEO_AGENT_ID / PI_SESSION_ID / worktree）",
    "  --label <text>          便于状态页辨识的标签（默认取分支与 worktree 目录名）",
    "  --no-daemon-check       跳过 daemon 状态检查（仅用于离线锁测试，或既有预览宿主经离线身份预检后的持锁自愈）",
    "  --json                  输出结构化 JSON（等待进度日志仍输出到 stderr）",
  ].join("\n"));
}

/**
 * @param {string[]} rawArgv
 */
async function main(rawArgv) {
  const dashDashIndex = rawArgv.indexOf("--");
  const cliArgs = dashDashIndex === -1 ? rawArgv : rawArgv.slice(0, dashDashIndex);
  const trailingArgs = dashDashIndex === -1 ? [] : rawArgv.slice(dashDashIndex + 1);

  const command = cliArgs[0];
  if (!command || command === "-h" || command === "--help" || command === "help") {
    printHelp();
    return;
  }

  const { values } = parseArgs({
    args: cliArgs.slice(1),
    allowPositionals: true,
    options: {
      home: { type: "string" },
      "server-id": { type: "string" },
      listen: { type: "string" },
      owner: { type: "string" },
      label: { type: "string" },
      token: { type: "string" },
      ref: { type: "string" },
      deploy: { type: "boolean", default: false },
      ttl: { type: "string" },
      "wait-timeout": { type: "string" },
      grace: { type: "string" },
      "handoff-grace": { type: "string" },
      "poll-ms": { type: "string" },
      "check-daemon": { type: "boolean", default: false },
      "no-daemon-check": { type: "boolean", default: false },
      "keep-on-error": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      reason: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    printHelp();
    return;
  }

  const identity = resolveOwnerIdentity({
    owner: values.owner,
    label: values.label,
    env: process.env,
    cwd: process.cwd(),
  });

  const ttlMs = parseSecondsFlag(values.ttl, DEFAULT_TTL_MS, "ttl");
  const waitTimeoutMs = parseSecondsFlag(values["wait-timeout"], DEFAULT_WAIT_TIMEOUT_MS, "wait-timeout");
  const graceMs = parseSecondsFlag(values.grace, DEFAULT_GRACE_MS, "grace");
  const handoffGraceMs = parseSecondsFlag(values["handoff-grace"], DEFAULT_HANDOFF_GRACE_MS, "handoff-grace");
  const pollMs = parseMsFlag(values["poll-ms"], DEFAULT_POLL_MS, "poll-ms");

  const coordinator = createPreviewCoordinator({
    previewHome: values.home ?? DEFAULT_PREVIEW_HOME,
    expectedServerId: values["server-id"] ?? DEFAULT_SERVER_ID,
    expectedListen: values.listen ?? DEFAULT_LISTEN,
    ttlMs,
    waitTimeoutMs,
    graceMs,
    handoffGraceMs,
    pollMs,
    onWaitTick(info) {
      const holderDesc = info.holder
        ? `${info.holder.label} (${info.holder.ownerId}, expires in ${formatDuration(info.holder.expiresAt - Date.now())})`
        : "handoff window";
      console.error(
        `[preview-queue] queued at #${info.position}/${info.queueLength} as ${identity.label}; waiting for ${holderDesc}...`,
      );
    },
  });

  const controller = new AbortController();
  const onSigTerm = () => controller.abort("SIGTERM");
  const onSigInt = () => controller.abort("SIGINT");
  process.on("SIGTERM", onSigTerm);
  process.on("SIGINT", onSigInt);

  try {
    switch (command) {
      case "acquire": {
        const result = await coordinator.acquire({
          ownerId: identity.ownerId,
          label: identity.label,
          branch: identity.branch,
          worktree: identity.worktree,
          ttlMs,
          waitTimeoutMs,
          graceMs,
          handoffGraceMs,
          pollMs,
          ref: values.ref,
          deploy: values.deploy,
          checkDaemon: !values["no-daemon-check"],
          keepOnError: values["keep-on-error"],
          signal: controller.signal,
        });
        if (values.json) {
          console.log(JSON.stringify(result, null, 2));
        } else if (result.status === "acquired") {
          const refNote = result.lease.ref ? ` | ref: ${result.lease.ref}` : "";
          console.log(
            `Preview lease acquired (${result.reentrant ? "re-entrant" : "new"}) for ${result.lease.label} [${result.lease.ownerId}]${refNote}`,
          );
          console.log(`TTL: ${formatDuration(result.lease.expiresAt - Date.now())} | URL: ${result.settingsUrl}`);
          console.log("When finished, release immediately with: npm run preview -- release");
        } else if (result.status === "queued") {
          console.log(
            `Preview host busy; FIFO seat #${result.position}/${result.queueLength} preserved for ${formatDuration(result.graceMs)} (reason=${result.reason}).`,
          );
          if (result.holder) {
            console.log(
              `Current holder: ${result.holder.label} [${result.holder.ownerId}] (expires in ${formatDuration(result.holder.expiresAt - Date.now())})`,
            );
          }
          console.log("Re-run the same `npm run preview -- acquire ...` command to resume waiting without losing your place.");
        } else {
          console.log("Preview queue wait canceled.");
        }
        process.exitCode = result.exitCode;
        return;
      }

      case "deploy": {
        const result = await coordinator.deploy({
          ownerId: identity.ownerId,
          token: values.token ?? process.env.ZEONEST_PREVIEW_TOKEN,
          ref: values.ref ?? "HEAD",
          cwd: identity.worktree,
          ttlMs,
          handoffGraceMs,
        });
        if (values.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(`Preview host updated to ${result.ref} (status=${result.plugin.status}, serverId=${result.daemon.serverId}).`);
          console.log(`Settings URL: ${result.settingsUrl} | Lease TTL: ${formatDuration(result.lease.expiresAt - Date.now())}`);
        }
        return;
      }

      case "renew": {
        const result = await coordinator.renew({
          ownerId: identity.ownerId,
          token: values.token ?? process.env.ZEONEST_PREVIEW_TOKEN,
          ttlMs,
          handoffGraceMs,
        });
        if (values.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(
            `Preview lease renewed for ${result.lease.label} [${result.lease.ownerId}] (TTL: ${formatDuration(result.lease.expiresAt - Date.now())}).`,
          );
        }
        return;
      }

      case "release": {
        const result = await coordinator.release({
          ownerId: identity.ownerId,
          token: values.token ?? process.env.ZEONEST_PREVIEW_TOKEN,
          force: values.force,
          reason: values.reason,
          handoffGraceMs,
        });
        if (values.json) {
          console.log(JSON.stringify(result, null, 2));
        } else if (result.status === "released") {
          const next = result.nextWaiter
            ? ` Next in queue: ${result.nextWaiter.label} [${result.nextWaiter.ownerId}] (${result.nextWaiter.mode}).`
            : " Queue is empty.";
          console.log(`Released preview lease previously held by ${result.released?.label}.${next}`);
        } else {
          console.log("Preview host is already idle.");
        }
        return;
      }

      case "cancel": {
        const result = await coordinator.cancel({ ownerId: identity.ownerId, handoffGraceMs });
        if (values.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(
            result.removed
              ? `Removed ${identity.ownerId} from preview queue (remaining: ${result.queueLength}).`
              : `${identity.ownerId} was not in the preview queue.`,
          );
        }
        return;
      }

      case "status": {
        const result = await coordinator.status({
          checkDaemon: values["check-daemon"],
          ownerId: identity.ownerId,
          handoffGraceMs,
        });
        if (values.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(`Preview home: ${result.previewHome} (${result.previewUrl}, expected ${result.expectedServerId})`);
          if (result.holder) {
            console.log(
              `Holder: ${result.holder.label} [${result.holder.ownerId}] | ref=${result.holder.ref ?? "-"} | expires in ${formatDuration(result.holderRemainingMs)}`,
            );
          } else {
            console.log("Holder: <idle>");
          }
          if (result.queue.length === 0) {
            console.log("Queue: <empty>");
          } else {
            console.log(`Queue (${result.queue.length}):`);
            result.queue.forEach((waiter, idx) => {
              const tail = waiter.mode === "grace"
                ? `grace (${formatDuration(waiter.graceUntil - result.now)} left${waiter.handoffDeadline ? `, handoff ${formatDuration(waiter.handoffDeadline - result.now)}` : ""})`
                : `waiting (pid=${waiter.pid})`;
              console.log(`  #${idx + 1} ${waiter.label} [${waiter.ownerId}] - ${tail}`);
            });
          }
          if (result.daemon) {
            console.log(
              `Daemon: running (serverId=${result.daemon.serverId}, version=${result.daemon.daemonVersion}, listen=${result.daemon.listen})`,
            );
          }
        }
        return;
      }

      case "ls": {
        const result = await coordinator.ls({ ownerId: identity.ownerId });
        if (values.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(
            `zeonest: status=${result.plugin.status} revision=${result.plugin.installation?.currentRevision ?? "unknown"} serverId=${result.daemon.serverId}`,
          );
        }
        return;
      }

      case "logs": {
        const extraArgs = [...trailingArgs];
        if (values.json && !extraArgs.includes("--json")) {
          extraArgs.push("--json");
        }
        const result = await coordinator.logs({ ownerId: identity.ownerId, extraArgs });
        if (result.stdout) process.stdout.write(result.stdout);
        if (result.stderr) process.stderr.write(result.stderr);
        return;
      }

      case "run": {
        const [runCmd, ...runArgs] = trailingArgs;
        if (!runCmd) {
          throw new Error("Missing command after `--`. Example: npm run preview -- run --deploy -- node verify.mjs");
        }
        const result = await coordinator.run({
          ownerId: identity.ownerId,
          label: identity.label,
          branch: identity.branch,
          worktree: identity.worktree,
          command: runCmd,
          args: runArgs,
          ref: values.ref,
          deploy: values.deploy,
          ttlMs,
          waitTimeoutMs,
          graceMs,
          handoffGraceMs,
          pollMs,
          checkDaemon: !values["no-daemon-check"],
          signal: controller.signal,
        });
        if (values.json && result.status !== "completed") {
          console.log(JSON.stringify(result, null, 2));
        }
        process.exitCode = result.exitCode;
        return;
      }

      default:
        throw new Error(`Unknown preview command "${command}". Run \`npm run preview -- --help\` for usage.`);
    }
  } finally {
    process.off("SIGTERM", onSigTerm);
    process.off("SIGINT", onSigInt);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
