import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import type { LogcatBuffer, LogcatEntry, LogcatStreamEvent } from "../shared/contracts";
import { parseLogcatLine } from "../shared/logcat";
import { listDeviceProcesses } from "./devices";
import { assertPosixHost, assertValidSerial, runCommand } from "./tools";

const FLUSH_INTERVAL_MS = 40;
const MAX_BATCH_SIZE = 200;
const MAX_LINE_BYTES = 32 * 1024;
const PROCESS_REFRESH_MS = 8000;

export interface LogcatStreamOptions {
  adbPath: string;
  serial: string;
  buffers?: LogcatBuffer[];
  sinceTail?: number;
  env?: NodeJS.ProcessEnv;
  onEvent: (event: LogcatStreamEvent) => void;
  onClose?: (error?: Error) => void;
}

export class LogcatStreamController {
  private child: ChildProcess | null = null;
  private stopped = false;
  private nextId = 1;
  private lineRemainder = "";
  private pendingEntries: LogcatEntry[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private procTimer: ReturnType<typeof setInterval> | null = null;
  private processMap: Record<number, string> = {};
  private dirtyProcesses: Record<string, string> = {};
  private usedFallbackFormat = false;
  private receivedAnyLine = false;

  constructor(private readonly opts: LogcatStreamOptions) {}

  start(): void {
    assertPosixHost();
    const serial = assertValidSerial(this.opts.serial);
    void this.refreshProcesses(serial);
    this.procTimer = setInterval(() => {
      if (!this.stopped) void this.refreshProcesses(serial);
    }, PROCESS_REFRESH_MS);
    this.spawnLogcat(serial, true);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.procTimer) {
      clearInterval(this.procTimer);
      this.procTimer = null;
    }
    this.pendingEntries = [];
    this.killChild();
  }

  private killChild(): void {
    const proc = this.child;
    this.child = null;
    if (!proc) return;
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        if (!proc.killed) proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, 800);
  }

  private async refreshProcesses(serial: string): Promise<void> {
    try {
      const list = await listDeviceProcesses(this.opts.adbPath, serial, this.opts.env);
      if (this.stopped) return;
      let changed = false;
      for (const proc of list) {
        if (this.processMap[proc.pid] !== proc.name) {
          this.processMap[proc.pid] = proc.name;
          this.dirtyProcesses[String(proc.pid)] = proc.name;
          changed = true;
        }
      }
      if (changed) this.scheduleFlush();
    } catch {
      // Best-effort process mapping; never break logcat stream.
    }
  }

  private spawnLogcat(serial: string, includeUid: boolean): void {
    if (this.stopped) return;
    const args: string[] = ["-s", serial, "logcat", "-v", includeUid ? "threadtime,uid" : "threadtime"];
    const buffers = this.opts.buffers?.length ? this.opts.buffers : ["main", "system", "crash"];
    for (const buf of buffers) {
      args.push("-b", buf);
    }
    const tail = this.opts.sinceTail ?? 500;
    if (tail > 0) {
      args.push("-T", String(tail));
    }

    const child = spawn(this.opts.adbPath, args, {
      cwd: tmpdir(),
      env: this.opts.env ?? process.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    let stderrText = "";

    this.opts.onEvent({ kind: "status", state: "connected" });

    child.stdout?.on("data", (chunk: Buffer) => {
      if (this.stopped || this.child !== child) return;
      const text = this.lineRemainder + chunk.toString("utf8");
      const lines = text.split("\n");
      this.lineRemainder = lines.pop() ?? "";
      if (this.lineRemainder.length > MAX_LINE_BYTES) {
        this.lineRemainder = this.lineRemainder.slice(-MAX_LINE_BYTES);
      }

      for (const raw of lines) {
        const parsed = parseLogcatLine(raw, this.nextId, this.processMap);
        if (!parsed) continue;
        this.nextId += 1;
        this.receivedAnyLine = true;
        this.pendingEntries.push(parsed);
        if (this.pendingEntries.length >= MAX_BATCH_SIZE) {
          this.flush();
        }
      }
      if (this.pendingEntries.length > 0) {
        this.scheduleFlush();
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrText.length < 4096) stderrText += chunk.toString("utf8");
    });

    child.once("error", (err) => {
      if (this.stopped || this.child !== child) return;
      this.stop();
      this.opts.onEvent({ kind: "status", state: "error", message: err.message });
      this.opts.onClose?.(err);
    });

    child.once("close", (code) => {
      if (this.stopped || this.child !== child) return;
      this.flush();
      // Fallback to plain `-v threadtime` if device rejected `threadtime,uid`
      if (includeUid && !this.usedFallbackFormat && !this.receivedAnyLine && code !== 0) {
        this.usedFallbackFormat = true;
        this.lineRemainder = "";
        this.spawnLogcat(serial, false);
        return;
      }
      this.stop();
      if (code !== 0 && code !== null) {
        const msg = stderrText.trim() || `adb logcat 异常退出（退出码 ${String(code)}）`;
        this.opts.onEvent({ kind: "status", state: "error", message: msg });
        this.opts.onClose?.(new Error(msg));
      } else {
        this.opts.onClose?.();
      }
    });
  }

  private scheduleFlush(): void {
    if (this.stopped || this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, FLUSH_INTERVAL_MS);
  }

  private flush(): void {
    if (this.stopped) return;
    const entries = this.pendingEntries;
    const hasProcs = Object.keys(this.dirtyProcesses).length > 0;
    if (entries.length === 0 && !hasProcs) return;

    this.pendingEntries = [];
    const processes = hasProcs ? this.dirtyProcesses : undefined;
    this.dirtyProcesses = {};

    this.opts.onEvent({
      kind: "batch",
      entries,
      processes,
    });
  }
}

export async function clearDeviceLogcat(
  adbPath: string,
  serial: string,
  buffers: LogcatBuffer[] | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const args = ["-s", cleanSerial, "logcat"];
  if (buffers?.length) {
    for (const buf of buffers) {
      args.push("-b", buf);
    }
  }
  args.push("-c");
  const res = await runCommand(adbPath, args, { env, timeoutMs: 8000 });
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `清空 Logcat 失败（退出码 ${String(res.code)}）`);
  }
}
