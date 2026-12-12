import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { spawnProcess } from "@getpaseo/plugin/server";
import type { MirrorInputEvent, ToolProbeResult } from "../shared/contracts";
import {
  ANDROID_KEYCODES,
  encodeH264Config,
  encodeH264Data,
  encodeMirrorMeta,
  encodePngFrame,
  readPngDimensions,
} from "../shared/mirror-protocol";
import type { MirrorEnginePreference } from "../shared/settings";
import {
  ANDROID_KEY_ACTION,
  ANDROID_MOTION_ACTION,
  ScrcpyVideoDemuxer,
  serializeBackOrScreenOn,
  serializeCollapsePanels,
  serializeExpandNotificationPanel,
  serializeInjectKeycode,
  serializeInjectScrollEvent,
  serializeInjectText,
  serializeInjectTouchEvent,
  serializeRotateDevice,
  serializeSetClipboard,
  serializeSetDisplayPower,
} from "./scrcpy-protocol";
import {
  assertPosixHost,
  assertValidSerial,
  parseSafeArgs,
  posixSingleQuote,
  runBinaryCommand,
  runCommand,
} from "./tools";

const REMOTE_SCRCPY_SERVER_PATH = "/data/local/tmp/zeonest-scrcpy-server.jar";
const SCREENCAP_MIN_INTERVAL_MS = 220;

export interface StartMirrorOptions {
  tools: ToolProbeResult;
  serial: string;
  engine: MirrorEnginePreference;
  maxSize: number;
  maxFps: number;
  bitRateMbps: number;
  env?: NodeJS.ProcessEnv;
  onFrame: (frame: Uint8Array) => void;
  onClose?: (error?: Error) => void;
}

interface ActiveSession {
  id: number;
  serial: string;
  mode: "scrcpy" | "screencap";
  controlSocket?: Socket;
  width: number;
  height: number;
  stop: () => void;
}

function allocateEphemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("无法分配本地端口")));
        return;
      }
      const port = addr.port;
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function connectSocket(port: number, timeoutMs = 2000): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host: "127.0.0.1", port });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(new Error("连接 scrcpy 本地端口超时"));
    }, timeoutMs);

    sock.once("connect", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.setNoDelay(true);
      resolve(sock);
    });
    sock.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

function escapeAdbInputText(text: string): string {
  // adb shell input text treats %s as space and requires shell-safe single quoting
  return text.replaceAll(" ", "%s");
}

function commandToKeycode(cmd: Extract<MirrorInputEvent, { type: "action" }>["command"]): number | null {
  switch (cmd) {
    case "back":
      return ANDROID_KEYCODES.BACK;
    case "home":
      return ANDROID_KEYCODES.HOME;
    case "recents":
      return ANDROID_KEYCODES.APP_SWITCH;
    case "power":
      return ANDROID_KEYCODES.POWER;
    case "volume_up":
      return ANDROID_KEYCODES.VOLUME_UP;
    case "volume_down":
      return ANDROID_KEYCODES.VOLUME_DOWN;
    case "wake":
      return ANDROID_KEYCODES.WAKEUP;
    default:
      return null;
  }
}

export class MirrorSessionManager {
  private sessions = new Map<string, ActiveSession>();
  private nextSessionId = 1;
  private clipboardSeq = 1n;

  startSession(opts: StartMirrorOptions): () => void {
    assertPosixHost();
    const serial = assertValidSerial(opts.serial);
    if (!opts.tools.adb) {
      throw new Error("未检测到 adb，无法启动设备投屏。");
    }

    // Stop any previous session for the same serial before starting the new one.
    const existing = this.sessions.get(serial);
    if (existing) {
      existing.stop();
      this.sessions.delete(serial);
    }

    const sessionId = this.nextSessionId++;
    let stopped = false;
    let activeCleanup: (() => void) | null = null;

    const session: ActiveSession = {
      id: sessionId,
      serial,
      mode: "screencap",
      width: 0,
      height: 0,
      stop: () => {
        if (stopped) return;
        stopped = true;
        activeCleanup?.();
        activeCleanup = null;
        if (this.sessions.get(serial)?.id === sessionId) {
          this.sessions.delete(serial);
        }
      },
    };
    this.sessions.set(serial, session);

    const isStillActive = () => !stopped && this.sessions.get(serial)?.id === sessionId;

    const run = async () => {
      const wantScrcpy = opts.engine === "scrcpy" || opts.engine === "auto";
      const scrcpyInfo = opts.tools.scrcpy;

      if (wantScrcpy && scrcpyInfo?.serverPath && scrcpyInfo.version) {
        try {
          await this.runScrcpySession({
            opts,
            serial,
            session,
            scrcpyServerPath: scrcpyInfo.serverPath,
            scrcpyVersion: scrcpyInfo.version,
            scrcpyMajor: scrcpyInfo.majorVersion ?? 3,
            isStillActive,
            setCleanup: (fn) => {
              activeCleanup = fn;
            },
          });
          return;
        } catch (err) {
          if (!isStillActive()) return;
          const reason = err instanceof Error ? err.message : String(err);
          if (opts.engine === "scrcpy") {
            opts.onFrame(encodeMirrorMeta({ kind: "error", message: `scrcpy-server 启动失败：${reason}` }));
            opts.onClose?.(new Error(reason));
            return;
          }
          // Auto mode: seamlessly fall back to ADB screencap
          opts.onFrame(
            encodeMirrorMeta({
              kind: "status",
              engine: "screencap",
              warning: `scrcpy-server 不可用（${reason}），已自动切换为 ADB 截屏流模式。`,
            }),
          );
        }
      } else if (opts.engine === "scrcpy") {
        const msg = "未检测到宿主 scrcpy / scrcpy-server，请在配置页设置路径或切换为自动/截屏流模式。";
        opts.onFrame(encodeMirrorMeta({ kind: "error", message: msg }));
        opts.onClose?.(new Error(msg));
        return;
      }

      if (!isStillActive()) return;
      session.mode = "screencap";
      await this.runScreencapLoop({
        opts,
        serial,
        session,
        isStillActive,
        setCleanup: (fn) => {
          activeCleanup = fn;
        },
      });
    };

    void run().catch((err) => {
      if (!isStillActive()) return;
      const error = err instanceof Error ? err : new Error(String(err));
      opts.onFrame(encodeMirrorMeta({ kind: "error", message: error.message }));
      opts.onClose?.(error);
    });

    return () => session.stop();
  }

  private async runScrcpySession(params: {
    opts: StartMirrorOptions;
    serial: string;
    session: ActiveSession;
    scrcpyServerPath: string;
    scrcpyVersion: string;
    scrcpyMajor: number;
    isStillActive: () => boolean;
    setCleanup: (fn: () => void) => void;
  }): Promise<void> {
    const { opts, serial, session, scrcpyServerPath, scrcpyVersion, scrcpyMajor, isStillActive } = params;
    const adbPath = opts.tools.adb!.path;
    const env = opts.env ?? process.env;

    // 1. Push scrcpy-server JAR to device
    const pushRes = await runCommand(adbPath, ["-s", serial, "push", scrcpyServerPath, REMOTE_SCRCPY_SERVER_PATH], {
      env,
      timeoutMs: 15_000,
    });
    if (pushRes.code !== 0) {
      throw new Error(pushRes.stderr.trim() || "推送 scrcpy-server 失败");
    }
    if (!isStillActive()) return;

    // 2. Forward local port to device abstract socket
    const port = await allocateEphemeralPort();
    const scid = (randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, "0");
    const socketName = `localabstract:scrcpy_${scid}`;
    const fwdRes = await runCommand(adbPath, ["-s", serial, "forward", `tcp:${String(port)}`, socketName], {
      env,
      timeoutMs: 5000,
    });
    if (fwdRes.code !== 0) {
      throw new Error(fwdRes.stderr.trim() || "adb forward 端口映射失败");
    }

    let child: ChildProcess | null = null;
    let videoSocket: Socket | null = null;
    let controlSocket: Socket | null = null;
    let cleaned = false;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      session.controlSocket = undefined;
      try {
        videoSocket?.destroy();
      } catch {
        // ignore
      }
      try {
        controlSocket?.destroy();
      } catch {
        // ignore
      }
      if (child) {
        const proc = child;
        child = null;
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
        }, 700);
      }
      void runCommand(adbPath, ["-s", serial, "forward", "--remove", `tcp:${String(port)}`], {
        env,
        timeoutMs: 3000,
      });
    };
    params.setCleanup(cleanup);

    if (!isStillActive()) {
      cleanup();
      return;
    }

    // 3. Launch scrcpy-server via app_process
    const serverArgs = [
      `CLASSPATH=${REMOTE_SCRCPY_SERVER_PATH}`,
      "app_process",
      "/",
      "com.genymobile.scrcpy.Server",
      scrcpyVersion,
      `scid=${scid}`,
      "log_level=warn",
      "tunnel_forward=true",
      "audio=false",
      "control=true",
      "video_codec=h264",
      "cleanup=true",
      `max_fps=${String(opts.maxFps)}`,
      `video_bit_rate=${String(opts.bitRateMbps * 1_000_000)}`,
    ];
    if (opts.maxSize > 0) {
      serverArgs.push(`max_size=${String(opts.maxSize)}`);
    }

    child = spawn(adbPath, ["-s", serial, "shell", serverArgs.join(" ")], {
      cwd: tmpdir(),
      env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let serverErr = "";
    let serverExited = false;
    child.stderr?.on("data", (buf: Buffer) => {
      if (serverErr.length < 2048) serverErr += buf.toString("utf8");
    });
    child.stdout?.on("data", (buf: Buffer) => {
      if (serverErr.length < 2048) serverErr += buf.toString("utf8");
    });
    child.once("close", () => {
      serverExited = true;
    });

    // 4. Connect video socket and verify handshake dummy byte (with retries while app_process starts)
    let connectedVideo: Socket | null = null;
    let firstDataChunk: Buffer | null = null;
    const deadline = Date.now() + 4500;

    while (Date.now() < deadline && isStillActive() && !serverExited) {
      try {
        const sock = await connectSocket(port, 800);
        const firstChunk = await new Promise<Buffer | null>((resolve) => {
          let done = false;
          const finish = (chunk: Buffer | null) => {
            if (done) return;
            done = true;
            clearTimeout(waitTimer);
            resolve(chunk);
          };
          const waitTimer = setTimeout(() => finish(null), 500);
          sock.once("data", (buf) => finish(buf));
          sock.once("close", () => finish(null));
          sock.once("error", () => finish(null));
        });
        if (firstChunk && firstChunk.length > 0) {
          connectedVideo = sock;
          firstDataChunk = firstChunk;
          break;
        }
        sock.destroy();
      } catch {
        // retry until deadline
      }
      await sleep(140);
    }

    if (!connectedVideo || !firstDataChunk) {
      cleanup();
      throw new Error(serverErr.trim() || "等待 scrcpy-server 握手超时");
    }

    videoSocket = connectedVideo;
    // Connect control socket second (scrcpy server accepts video -> control when audio=false)
    try {
      controlSocket = await connectSocket(port, 2500);
      controlSocket.on("error", () => {});
      session.controlSocket = controlSocket;
    } catch {
      // Control socket failure is non-fatal; input falls back to adb shell input.
    }

    session.mode = "scrcpy";

    await new Promise<void>((resolve, reject) => {
      let handshakeMetaReceived = false;
      const demuxer = new ScrcpyVideoDemuxer(scrcpyMajor, true, {
        onMetadata(meta) {
          if (!isStillActive()) return;
          handshakeMetaReceived = true;
          session.width = meta.width;
          session.height = meta.height;
          opts.onFrame(
            encodeMirrorMeta({
              kind: "meta",
              engine: "scrcpy",
              codec: "h264",
              width: meta.width,
              height: meta.height,
              deviceName: meta.deviceName,
              scrcpyVersion,
              fps: opts.maxFps,
            }),
          );
        },
        onSessionResize(w, h) {
          if (!isStillActive()) return;
          session.width = w;
          session.height = h;
          opts.onFrame(
            encodeMirrorMeta({
              kind: "meta",
              engine: "scrcpy",
              codec: "h264",
              width: w,
              height: h,
              scrcpyVersion,
              fps: opts.maxFps,
            }),
          );
        },
        onPacket(packet) {
          if (!isStillActive()) return;
          if (packet.isConfig) {
            opts.onFrame(encodeH264Config(session.width, session.height, packet.payload));
          } else {
            opts.onFrame(encodeH264Data(packet.isKeyFrame, packet.ptsMs, packet.payload));
          }
        },
        onError(err) {
          cleanup();
          reject(err);
        },
      });

      videoSocket!.on("data", (chunk: Buffer) => {
        if (!isStillActive()) return;
        demuxer.push(chunk);
      });
      videoSocket!.once("error", (err) => {
        cleanup();
        if (handshakeMetaReceived) resolve();
        else reject(err);
      });
      videoSocket!.once("close", () => {
        cleanup();
        if (!handshakeMetaReceived && isStillActive()) {
          reject(new Error(serverErr.trim() || "scrcpy-server 连接意外关闭"));
        } else {
          if (isStillActive()) opts.onClose?.();
          resolve();
        }
      });

      demuxer.push(firstDataChunk!);
    });
  }

  private async runScreencapLoop(params: {
    opts: StartMirrorOptions;
    serial: string;
    session: ActiveSession;
    isStillActive: () => boolean;
    setCleanup: (fn: () => void) => void;
  }): Promise<void> {
    const { opts, serial, session, isStillActive } = params;
    const adbPath = opts.tools.adb!.path;
    const env = opts.env ?? process.env;
    let loopStopped = false;
    params.setCleanup(() => {
      loopStopped = true;
    });

    let sentMeta = false;
    let consecutiveFailures = 0;

    while (isStillActive() && !loopStopped) {
      const started = Date.now();
      const res = await runBinaryCommand(adbPath, ["-s", serial, "exec-out", "screencap", "-p"], {
        env,
        timeoutMs: 6000,
        maxStdoutBytes: 16 * 1024 * 1024,
      });

      if (!isStillActive() || loopStopped) break;

      const dims = res.code === 0 ? readPngDimensions(res.stdout) : null;
      if (dims) {
        consecutiveFailures = 0;
        if (!sentMeta || session.width !== dims.width || session.height !== dims.height) {
          sentMeta = true;
          session.width = dims.width;
          session.height = dims.height;
          opts.onFrame(
            encodeMirrorMeta({
              kind: "meta",
              engine: "screencap",
              codec: "png",
              width: dims.width,
              height: dims.height,
            }),
          );
        }
        const pngBytes = new Uint8Array(res.stdout.buffer, res.stdout.byteOffset, res.stdout.byteLength);
        opts.onFrame(encodePngFrame(dims.width, dims.height, pngBytes));
      } else {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 4) {
          const msg = res.stderr.trim() || "ADB screencap 连续获取画面失败，请确认设备已解锁并在线。";
          opts.onFrame(encodeMirrorMeta({ kind: "error", message: msg }));
          opts.onClose?.(new Error(msg));
          return;
        }
      }

      const elapsed = Date.now() - started;
      const waitMs = Math.max(80, SCREENCAP_MIN_INTERVAL_MS - elapsed);
      await sleep(waitMs);
    }
  }

  async sendInput(
    adbPath: string,
    serial: string,
    event: MirrorInputEvent,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<{ ok: boolean; mode: "scrcpy" | "adb" }> {
    assertPosixHost();
    const cleanSerial = assertValidSerial(serial);
    const session = this.sessions.get(cleanSerial);
    const sock = session?.mode === "scrcpy" ? session.controlSocket : undefined;

    if (session && sock && !sock.destroyed && sock.writable) {
      const packets = this.encodeScrcpyInputPackets(event, session.width || 1080, session.height || 1920);
      if (packets.length > 0) {
        for (const pkt of packets) {
          sock.write(pkt);
        }
        return { ok: true, mode: "scrcpy" };
      }
    }

    await this.sendAdbInputFallback(adbPath, cleanSerial, event, env);
    return { ok: true, mode: "adb" };
  }

  private encodeScrcpyInputPackets(event: MirrorInputEvent, fallbackW: number, fallbackH: number): Buffer[] {
    switch (event.type) {
      case "touch": {
        let action: number = ANDROID_MOTION_ACTION.UP;
        if (event.action === "down") action = ANDROID_MOTION_ACTION.DOWN;
        else if (event.action === "move") action = ANDROID_MOTION_ACTION.MOVE;
        return [
          serializeInjectTouchEvent({
            action,
            pointerId: event.pointerId === undefined ? undefined : BigInt(event.pointerId),
            x: event.x,
            y: event.y,
            width: event.width,
            height: event.height,
          }),
        ];
      }
      case "tap":
        return [
          serializeInjectTouchEvent({
            action: ANDROID_MOTION_ACTION.DOWN,
            x: event.x,
            y: event.y,
            width: fallbackW,
            height: fallbackH,
          }),
          serializeInjectTouchEvent({
            action: ANDROID_MOTION_ACTION.UP,
            x: event.x,
            y: event.y,
            width: fallbackW,
            height: fallbackH,
          }),
        ];
      case "scroll":
        return [
          serializeInjectScrollEvent({
            x: event.x,
            y: event.y,
            width: event.width,
            height: event.height,
            hScroll: event.hScroll,
            vScroll: event.vScroll,
          }),
        ];
      case "key": {
        if (event.action === "down") {
          return [serializeInjectKeycode(ANDROID_KEY_ACTION.DOWN, event.keycode, 0, event.metaState)];
        }
        if (event.action === "up") {
          return [serializeInjectKeycode(ANDROID_KEY_ACTION.UP, event.keycode, 0, event.metaState)];
        }
        return [
          serializeInjectKeycode(ANDROID_KEY_ACTION.DOWN, event.keycode, 0, event.metaState),
          serializeInjectKeycode(ANDROID_KEY_ACTION.UP, event.keycode, 0, event.metaState),
        ];
      }
      case "text":
        return [serializeInjectText(event.text)];
      case "clipboard": {
        const seq = this.clipboardSeq++;
        return [serializeSetClipboard(seq, event.paste, event.text)];
      }
      case "action": {
        if (event.command === "back") {
          return [
            serializeBackOrScreenOn(ANDROID_KEY_ACTION.DOWN),
            serializeBackOrScreenOn(ANDROID_KEY_ACTION.UP),
          ];
        }
        if (event.command === "rotate") return [serializeRotateDevice()];
        if (event.command === "expand_notifications") return [serializeExpandNotificationPanel()];
        if (event.command === "collapse_panels") return [serializeCollapsePanels()];
        if (event.command === "wake") return [serializeSetDisplayPower(true)];
        const kc = commandToKeycode(event.command);
        if (kc !== null) {
          return [
            serializeInjectKeycode(ANDROID_KEY_ACTION.DOWN, kc),
            serializeInjectKeycode(ANDROID_KEY_ACTION.UP, kc),
          ];
        }
        return [];
      }
      default:
        return [];
    }
  }

  private async sendAdbInputFallback(
    adbPath: string,
    serial: string,
    event: MirrorInputEvent,
    env: NodeJS.ProcessEnv,
  ): Promise<void> {
    switch (event.type) {
      case "tap":
        await runCommand(
          adbPath,
          ["-s", serial, "shell", "input", "tap", String(Math.round(event.x)), String(Math.round(event.y))],
          { env, timeoutMs: 4000 },
        );
        return;
      case "touch":
        if (event.action === "up") {
          await runCommand(
            adbPath,
            ["-s", serial, "shell", "input", "tap", String(Math.round(event.x)), String(Math.round(event.y))],
            { env, timeoutMs: 4000 },
          );
        }
        return;
      case "swipe":
        await runCommand(
          adbPath,
          [
            "-s",
            serial,
            "shell",
            "input",
            "swipe",
            String(Math.round(event.x1)),
            String(Math.round(event.y1)),
            String(Math.round(event.x2)),
            String(Math.round(event.y2)),
            String(event.durationMs ?? 240),
          ],
          { env, timeoutMs: 5000 },
        );
        return;
      case "scroll": {
        const dy = Math.round(event.vScroll * 180);
        const dx = Math.round(event.hScroll * 180);
        await runCommand(
          adbPath,
          [
            "-s",
            serial,
            "shell",
            "input",
            "swipe",
            String(Math.round(event.x)),
            String(Math.round(event.y)),
            String(Math.max(0, Math.round(event.x + dx))),
            String(Math.max(0, Math.round(event.y + dy))),
            "180",
          ],
          { env, timeoutMs: 4000 },
        );
        return;
      }
      case "key":
        if (event.action !== "up") {
          await runCommand(adbPath, ["-s", serial, "shell", "input", "keyevent", String(event.keycode)], {
            env,
            timeoutMs: 4000,
          });
        }
        return;
      case "text":
      case "clipboard": {
        const escaped = escapeAdbInputText(event.text);
        await runCommand(
          adbPath,
          ["-s", serial, "shell", `input text ${posixSingleQuote(escaped)}`],
          { env, timeoutMs: 6000 },
        );
        return;
      }
      case "action": {
        if (event.command === "expand_notifications") {
          await runCommand(adbPath, ["-s", serial, "shell", "cmd", "statusbar", "expand-notifications"], {
            env,
            timeoutMs: 4000,
          });
          return;
        }
        if (event.command === "collapse_panels") {
          await runCommand(adbPath, ["-s", serial, "shell", "cmd", "statusbar", "collapse"], {
            env,
            timeoutMs: 4000,
          });
          return;
        }
        if (event.command === "rotate") {
          await runCommand(
            adbPath,
            [
              "-s",
              serial,
              "shell",
              "cur=$(settings get system user_rotation 2>/dev/null); settings put system accelerometer_rotation 0; if [ \"$cur\" = \"1\" ]; then settings put system user_rotation 0; else settings put system user_rotation 1; fi",
            ],
            { env, timeoutMs: 4000 },
          );
          return;
        }
        const kc = commandToKeycode(event.command);
        if (kc !== null) {
          await runCommand(adbPath, ["-s", serial, "shell", "input", "keyevent", String(kc)], {
            env,
            timeoutMs: 4000,
          });
        }
      }
    }
  }

  stopAll(): void {
    for (const session of [...this.sessions.values()]) {
      session.stop();
    }
    this.sessions.clear();
  }
}

export async function takeDeviceScreenshot(
  adbPath: string,
  serial: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ fileName: string; bytes: Uint8Array }> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const res = await runBinaryCommand(adbPath, ["-s", cleanSerial, "exec-out", "screencap", "-p"], {
    env,
    timeoutMs: 12_000,
    maxStdoutBytes: 24 * 1024 * 1024,
  });
  if (res.code !== 0 || res.stdout.length < 24 || !readPngDimensions(res.stdout)) {
    throw new Error(res.stderr.trim() || "截取设备屏幕失败，请确认设备在线。");
  }
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-").slice(0, 19);
  return {
    fileName: `android-${cleanSerial.replace(/[^A-Za-z0-9_-]/gu, "_")}-${stamp}.png`,
    bytes: new Uint8Array(res.stdout.buffer, res.stdout.byteOffset, res.stdout.byteLength),
  };
}

export function launchExternalScrcpy(
  scrcpyPath: string,
  serial: string,
  extraArgsRaw: string,
  env: NodeJS.ProcessEnv = process.env,
): { launched: boolean; pid?: number; command: string } {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const extraArgs = parseSafeArgs(extraArgsRaw);
  const args = ["-s", cleanSerial, ...extraArgs];
  const child = spawnProcess(scrcpyPath, args, {
    env,
    detached: true,
    stdio: "ignore",
  });
  const pid = child.pid;
  child.unref();
  return {
    launched: true,
    pid,
    command: [scrcpyPath, ...args].join(" "),
  };
}
