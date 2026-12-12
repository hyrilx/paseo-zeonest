// Exact scrcpy v2.x / v3.x / v4.x binary wire protocol (video demuxer + control serializer).

export const SCRCPY_CONTROL_TYPE = {
  INJECT_KEYCODE: 0,
  INJECT_TEXT: 1,
  INJECT_TOUCH_EVENT: 2,
  INJECT_SCROLL_EVENT: 3,
  BACK_OR_SCREEN_ON: 4,
  EXPAND_NOTIFICATION_PANEL: 5,
  EXPAND_SETTINGS_PANEL: 6,
  COLLAPSE_PANELS: 7,
  GET_CLIPBOARD: 8,
  SET_CLIPBOARD: 9,
  SET_DISPLAY_POWER: 10,
  ROTATE_DEVICE: 11,
} as const;

export const ANDROID_MOTION_ACTION = {
  DOWN: 0,
  UP: 1,
  MOVE: 2,
} as const;

export const ANDROID_KEY_ACTION = {
  DOWN: 0,
  UP: 1,
} as const;

const POINTER_ID_MOUSE = 0xffffffffffffffffn - 1n; // POINTER_ID_GENERIC_FINGER = -2 (0xFFFFFFFFFFFFFFFE)
const BUTTON_PRIMARY = 1;
const MAX_TEXT_BYTES = 300;
const MAX_CLIPBOARD_BYTES = 256 * 1024 - 14;
const MAX_VIDEO_PACKET_BYTES = 16 * 1024 * 1024;

export function serializeInjectKeycode(
  action: number,
  keycode: number,
  repeat = 0,
  metaState = 0,
): Buffer {
  const buf = Buffer.allocUnsafe(14);
  buf.writeUInt8(SCRCPY_CONTROL_TYPE.INJECT_KEYCODE, 0);
  buf.writeUInt8(action & 0xff, 1);
  buf.writeUInt32BE(keycode >>> 0, 2);
  buf.writeUInt32BE(repeat >>> 0, 6);
  buf.writeUInt32BE(metaState >>> 0, 10);
  return buf;
}

export function serializeInjectText(text: string): Buffer {
  const utf8 = Buffer.from(text, "utf8").subarray(0, MAX_TEXT_BYTES);
  const buf = Buffer.allocUnsafe(5 + utf8.length);
  buf.writeUInt8(SCRCPY_CONTROL_TYPE.INJECT_TEXT, 0);
  buf.writeUInt32BE(utf8.length, 1);
  utf8.copy(buf, 5);
  return buf;
}

export function serializeInjectTouchEvent(params: {
  action: number;
  pointerId?: bigint;
  x: number;
  y: number;
  width: number;
  height: number;
  pressure?: number;
  actionButton?: number;
  buttons?: number;
}): Buffer {
  const buf = Buffer.allocUnsafe(32);
  const clampedX = Math.max(0, Math.min(Math.round(params.width), Math.round(params.x)));
  const clampedY = Math.max(0, Math.min(Math.round(params.height), Math.round(params.y)));
  const w = Math.max(1, Math.min(65535, Math.round(params.width)));
  const h = Math.max(1, Math.min(65535, Math.round(params.height)));
  const pressureFloat = params.pressure ?? (params.action === ANDROID_MOTION_ACTION.UP ? 0 : 1);
  const pressureFixed = Math.max(0, Math.min(0xffff, Math.round(pressureFloat * 0xffff)));

  buf.writeUInt8(SCRCPY_CONTROL_TYPE.INJECT_TOUCH_EVENT, 0);
  buf.writeUInt8(params.action & 0xff, 1);
  buf.writeBigUInt64BE(params.pointerId ?? POINTER_ID_MOUSE, 2);
  buf.writeInt32BE(clampedX, 10);
  buf.writeInt32BE(clampedY, 14);
  buf.writeUInt16BE(w, 18);
  buf.writeUInt16BE(h, 20);
  buf.writeUInt16BE(pressureFixed, 22);
  buf.writeUInt32BE((params.actionButton ?? BUTTON_PRIMARY) >>> 0, 24);
  buf.writeUInt32BE(
    (params.buttons ?? (params.action === ANDROID_MOTION_ACTION.UP ? 0 : BUTTON_PRIMARY)) >>> 0,
    28,
  );
  return buf;
}

function encodeScrollFixed16(value: number): number {
  const clamped = Math.max(-16, Math.min(16, value));
  if (clamped >= 16) return 0x7fff;
  if (clamped <= -16) return -0x8000;
  return Math.round((clamped / 16) * 0x7fff);
}

export function serializeInjectScrollEvent(params: {
  x: number;
  y: number;
  width: number;
  height: number;
  hScroll: number;
  vScroll: number;
  buttons?: number;
}): Buffer {
  const buf = Buffer.allocUnsafe(21);
  buf.writeUInt8(SCRCPY_CONTROL_TYPE.INJECT_SCROLL_EVENT, 0);
  buf.writeInt32BE(Math.max(0, Math.round(params.x)), 1);
  buf.writeInt32BE(Math.max(0, Math.round(params.y)), 5);
  buf.writeUInt16BE(Math.max(1, Math.min(65535, Math.round(params.width))), 9);
  buf.writeUInt16BE(Math.max(1, Math.min(65535, Math.round(params.height))), 11);
  buf.writeInt16BE(encodeScrollFixed16(params.hScroll), 13);
  buf.writeInt16BE(encodeScrollFixed16(params.vScroll), 15);
  buf.writeUInt32BE((params.buttons ?? 0) >>> 0, 17);
  return buf;
}

export function serializeBackOrScreenOn(action: number): Buffer {
  return Buffer.from([SCRCPY_CONTROL_TYPE.BACK_OR_SCREEN_ON, action & 0xff]);
}

export function serializeExpandNotificationPanel(): Buffer {
  return Buffer.from([SCRCPY_CONTROL_TYPE.EXPAND_NOTIFICATION_PANEL]);
}

export function serializeCollapsePanels(): Buffer {
  return Buffer.from([SCRCPY_CONTROL_TYPE.COLLAPSE_PANELS]);
}

export function serializeSetClipboard(sequence: bigint, paste: boolean, text: string): Buffer {
  const utf8 = Buffer.from(text, "utf8").subarray(0, MAX_CLIPBOARD_BYTES);
  const buf = Buffer.allocUnsafe(14 + utf8.length);
  buf.writeUInt8(SCRCPY_CONTROL_TYPE.SET_CLIPBOARD, 0);
  buf.writeBigUInt64BE(sequence, 1);
  buf.writeUInt8(paste ? 1 : 0, 9);
  buf.writeUInt32BE(utf8.length, 10);
  utf8.copy(buf, 14);
  return buf;
}

export function serializeSetDisplayPower(on: boolean): Buffer {
  return Buffer.from([SCRCPY_CONTROL_TYPE.SET_DISPLAY_POWER, on ? 1 : 0]);
}

export function serializeRotateDevice(): Buffer {
  return Buffer.from([SCRCPY_CONTROL_TYPE.ROTATE_DEVICE]);
}

// ---- Streaming Video Demuxer ----

export interface ScrcpyVideoMetadata {
  deviceName: string;
  codecId: number;
  width: number;
  height: number;
}

export interface ScrcpyMediaPacket {
  isConfig: boolean;
  isKeyFrame: boolean;
  ptsMs: number;
  payload: Uint8Array;
}

export interface ScrcpyDemuxerCallbacks {
  onDummyByte?: () => void;
  onMetadata: (meta: ScrcpyVideoMetadata) => void;
  onSessionResize?: (width: number, height: number) => void;
  onPacket: (packet: ScrcpyMediaPacket) => void;
  onError: (err: Error) => void;
}

type DemuxPhase = "dummy" | "device-meta" | "codec-meta" | "packet-header" | "packet-body";

export class ScrcpyVideoDemuxer {
  private buffer: Buffer = Buffer.alloc(0);
  private phase: DemuxPhase;
  private deviceName = "";
  private codecId = 0;
  private width = 0;
  private height = 0;
  private pendingHeader: { isConfig: boolean; isKeyFrame: boolean; ptsMs: number; size: number } | null = null;
  private failed = false;

  constructor(
    private readonly majorVersion: number,
    private readonly expectDummyByte: boolean,
    private readonly callbacks: ScrcpyDemuxerCallbacks,
  ) {
    this.phase = expectDummyByte ? "dummy" : "device-meta";
  }

  push(chunk: Buffer): void {
    if (this.failed || chunk.length === 0) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    this.drain();
  }

  private consume(n: number): Buffer {
    const slice = this.buffer.subarray(0, n);
    this.buffer = this.buffer.subarray(n);
    return slice;
  }

  private fail(msg: string): void {
    if (this.failed) return;
    this.failed = true;
    this.buffer = Buffer.alloc(0);
    this.callbacks.onError(new Error(msg));
  }

  private drain(): void {
    while (!this.failed) {
      if (this.phase === "dummy") {
        if (this.buffer.length < 1) return;
        this.consume(1);
        this.phase = "device-meta";
        this.callbacks.onDummyByte?.();
        continue;
      }

      if (this.phase === "device-meta") {
        if (this.buffer.length < 64) return;
        const raw = this.consume(64);
        const nullIdx = raw.indexOf(0);
        this.deviceName = (nullIdx >= 0 ? raw.subarray(0, nullIdx) : raw).toString("utf8").trim();
        this.phase = "codec-meta";
        continue;
      }

      if (this.phase === "codec-meta") {
        const needed = this.majorVersion >= 4 ? 4 : 12;
        if (this.buffer.length < needed) return;
        const raw = this.consume(needed);
        this.codecId = raw.readUInt32BE(0);
        if (this.majorVersion < 4) {
          this.width = raw.readUInt32BE(4);
          this.height = raw.readUInt32BE(8);
          this.callbacks.onMetadata({
            deviceName: this.deviceName,
            codecId: this.codecId,
            width: this.width,
            height: this.height,
          });
        }
        this.phase = "packet-header";
        continue;
      }

      if (this.phase === "packet-header") {
        if (this.buffer.length < 12) return;
        const hdr = this.consume(12);
        const b0 = hdr[0] ?? 0;

        // scrcpy v4+ session packet starts with MSB = 1
        if (this.majorVersion >= 4 && (b0 & 0x80) !== 0) {
          const w = hdr.readUInt32BE(4);
          const h = hdr.readUInt32BE(8);
          const first = this.width === 0 && this.height === 0;
          this.width = w;
          this.height = h;
          if (first) {
            this.callbacks.onMetadata({
              deviceName: this.deviceName,
              codecId: this.codecId,
              width: w,
              height: h,
            });
          } else {
            this.callbacks.onSessionResize?.(w, h);
          }
          continue;
        }

        const size = hdr.readUInt32BE(8);
        if (size > MAX_VIDEO_PACKET_BYTES) {
          this.fail(`scrcpy 视频包体积异常（${String(size)} 字节）`);
          return;
        }
        const ptsAndFlags = hdr.readBigUInt64BE(0);
        let isConfig: boolean;
        let isKeyFrame: boolean;
        let ptsUs: bigint;
        if (this.majorVersion >= 4) {
          isConfig = (b0 & 0x40) !== 0;
          isKeyFrame = (b0 & 0x20) !== 0;
          ptsUs = ptsAndFlags & 0x1fffffffffffffffn;
        } else {
          isConfig = (b0 & 0x80) !== 0;
          isKeyFrame = (b0 & 0x40) !== 0;
          ptsUs = ptsAndFlags & 0x3fffffffffffffffn;
        }
        const ptsMs = Number(ptsUs / 1000n) >>> 0;
        this.pendingHeader = { isConfig, isKeyFrame, ptsMs, size };
        this.phase = "packet-body";
        continue;
      }

      if (this.phase === "packet-body") {
        const hdr = this.pendingHeader;
        if (!hdr || this.buffer.length < hdr.size) return;
        const payloadBuf = this.consume(hdr.size);
        this.pendingHeader = null;
        this.phase = "packet-header";
        this.callbacks.onPacket({
          isConfig: hdr.isConfig,
          isKeyFrame: hdr.isKeyFrame,
          ptsMs: hdr.ptsMs,
          payload: new Uint8Array(payloadBuf.buffer, payloadBuf.byteOffset, payloadBuf.byteLength),
        });
      }
    }
  }
}
