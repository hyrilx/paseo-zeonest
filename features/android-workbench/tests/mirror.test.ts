import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decodeMirrorEnvelope } from "../shared/mirror-protocol";
import { MirrorSessionManager, takeDeviceScreenshot } from "../server/mirror";
import {
  ANDROID_KEY_ACTION,
  ANDROID_MOTION_ACTION,
  ScrcpyVideoDemuxer,
  serializeBackOrScreenOn,
  serializeInjectKeycode,
  serializeInjectScrollEvent,
  serializeInjectText,
  serializeInjectTouchEvent,
  serializeRotateDevice,
  serializeSetClipboard,
} from "../server/scrcpy-protocol";

test("scrcpy control message serializers match official Genymobile/scrcpy wire layout", () => {
  // INJECT_KEYCODE (14 bytes)
  const keyBuf = serializeInjectKeycode(ANDROID_KEY_ACTION.UP, 0x42, 5, 0x41);
  assert.deepEqual(
    [...keyBuf],
    [0, 1, 0, 0, 0, 0x42, 0, 0, 0, 5, 0, 0, 0, 0x41],
  );

  // INJECT_TEXT (5 + len)
  const textBuf = serializeInjectText("hello, world!");
  assert.equal(textBuf.length, 18);
  assert.equal(textBuf[0], 1);
  assert.equal(textBuf.readUInt32BE(1), 13);
  assert.equal(textBuf.subarray(5).toString("utf8"), "hello, world!");

  // INJECT_TOUCH_EVENT (32 bytes)
  const touchBuf = serializeInjectTouchEvent({
    action: ANDROID_MOTION_ACTION.DOWN,
    pointerId: 0x1234567887654321n,
    x: 100,
    y: 200,
    width: 1080,
    height: 1920,
    pressure: 1.0,
    actionButton: 1,
    buttons: 1,
  });
  assert.deepEqual(
    [...touchBuf],
    [
      2, 0,
      0x12, 0x34, 0x56, 0x78, 0x87, 0x65, 0x43, 0x21,
      0, 0, 0, 0x64, 0, 0, 0, 0xc8,
      0x04, 0x38, 0x07, 0x80,
      0xff, 0xff,
      0, 0, 0, 1,
      0, 0, 0, 1,
    ],
  );

  // INJECT_SCROLL_EVENT (21 bytes)
  const scrollBuf = serializeInjectScrollEvent({
    x: 260,
    y: 1026,
    width: 1080,
    height: 1920,
    hScroll: 16,
    vScroll: -16,
    buttons: 1,
  });
  assert.deepEqual(
    [...scrollBuf],
    [
      3,
      0, 0, 1, 4, 0, 0, 4, 2,
      4, 0x38, 7, 0x80,
      0x7f, 0xff,
      0x80, 0x00,
      0, 0, 0, 1,
    ],
  );

  // SET_CLIPBOARD (14 + len)
  const clipBuf = serializeSetClipboard(0x0102030405060708n, true, "hi");
  assert.deepEqual(
    [...clipBuf],
    [9, 1, 2, 3, 4, 5, 6, 7, 8, 1, 0, 0, 0, 2, 0x68, 0x69],
  );

  assert.deepEqual([...serializeBackOrScreenOn(1)], [4, 1]);
  assert.deepEqual([...serializeRotateDevice()], [11]);
});

test("ScrcpyVideoDemuxer parses fragmented v3.x and v4.x streams with session resize", () => {
  // ---- v3.x stream ----
  const metaV3Box: { value: { deviceName: string; width: number; height: number } | null } = { value: null };
  const packetsV3: Array<{ isConfig: boolean; isKeyFrame: boolean; ptsMs: number; size: number }> = [];
  const demux3 = new ScrcpyVideoDemuxer(3, true, {
    onMetadata(m) {
      metaV3Box.value = m;
    },
    onPacket(p) {
      packetsV3.push({ isConfig: p.isConfig, isKeyFrame: p.isKeyFrame, ptsMs: p.ptsMs, size: p.payload.length });
    },
    onError(err) {
      throw err;
    },
  });

  const devName = Buffer.alloc(64);
  devName.write("Pixel 8", "utf8");
  const codecMeta = Buffer.alloc(12);
  codecMeta.writeUInt32BE(0x68323634, 0); // "h264"
  codecMeta.writeUInt32BE(1080, 4);
  codecMeta.writeUInt32BE(2400, 8);

  const cfgHdr = Buffer.alloc(12);
  cfgHdr.writeBigUInt64BE(1n << 63n, 0); // config flag
  cfgHdr.writeUInt32BE(4, 8);
  const cfgData = Buffer.from([0, 0, 0, 1]);

  const keyHdr = Buffer.alloc(12);
  keyHdr.writeBigUInt64BE((1n << 62n) | 50_000n, 0); // keyframe + 50ms pts
  keyHdr.writeUInt32BE(3, 8);
  const keyData = Buffer.from([0x65, 0x88, 0x84]);

  const fullV3 = Buffer.concat([Buffer.from([0x00]), devName, codecMeta, cfgHdr, cfgData, keyHdr, keyData]);
  // Feed 7 bytes at a time to stress-test fragmentation
  for (let i = 0; i < fullV3.length; i += 7) {
    demux3.push(fullV3.subarray(i, i + 7));
  }
  assert.equal(metaV3Box.value?.deviceName, "Pixel 8");
  assert.equal(metaV3Box.value?.width, 1080);
  assert.equal(metaV3Box.value?.height, 2400);
  assert.equal(packetsV3.length, 2);
  assert.equal(packetsV3[0]?.isConfig, true);
  assert.equal(packetsV3[1]?.isKeyFrame, true);
  assert.equal(packetsV3[1]?.ptsMs, 50);

  // ---- v4.x stream with session resize ----
  const resizedBox: { value: [number, number] | null } = { value: null };
  const metaV4Box: { value: { width: number; height: number } | null } = { value: null };
  const demux4 = new ScrcpyVideoDemuxer(4, true, {
    onMetadata(m) {
      metaV4Box.value = m;
    },
    onSessionResize(w, h) {
      resizedBox.value = [w, h];
    },
    onPacket() {},
    onError(err) {
      throw err;
    },
  });
  const codecOnly = Buffer.alloc(4);
  codecOnly.writeUInt32BE(0x68323634, 0);
  const session1 = Buffer.alloc(12);
  session1[0] = 0x80;
  session1.writeUInt32BE(720, 4);
  session1.writeUInt32BE(1280, 8);
  const session2 = Buffer.alloc(12);
  session2[0] = 0x80;
  session2.writeUInt32BE(1280, 4);
  session2.writeUInt32BE(720, 8);
  demux4.push(Buffer.concat([Buffer.from([0x00]), devName, codecOnly, session1, session2]));
  assert.deepEqual(metaV4Box.value && [metaV4Box.value.width, metaV4Box.value.height], [720, 1280]);
  assert.deepEqual(resizedBox.value, [1280, 720]);
});

test("MirrorSessionManager runs screencap fallback + adb input and takes screenshots", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zeonest-mirror-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // Minimal valid 24-byte PNG header (400x800)
  const pngPath = join(dir, "frame.png");
  const png = Buffer.alloc(32);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  png.writeUInt32BE(400, 16);
  png.writeUInt32BE(800, 20);
  await writeFile(pngPath, png);

  const inputLog = join(dir, "input.log");
  const adbPath = join(dir, "adb");
  await writeFile(
    adbPath,
    `#!/bin/sh
if [ "$1" = "-s" ]; then shift 2; fi
case "$1" in
  exec-out)
    cat "${pngPath}"
    exit 0
    ;;
  shell)
    shift
    echo "$@" >> "${inputLog}"
    exit 0
    ;;
esac
exit 0
`,
    "utf8",
  );
  await chmod(adbPath, 0o755);

  const mgr = new MirrorSessionManager();
  t.after(() => mgr.stopAll());

  const decoded: ReturnType<typeof decodeMirrorEnvelope>[] = [];
  await new Promise<void>((resolve) => {
    const stop = mgr.startSession({
      tools: { adb: { path: adbPath, source: "config" }, issues: [] },
      serial: "emulator-5554",
      engine: "auto",
      maxSize: 1080,
      maxFps: 30,
      bitRateMbps: 4,
      onFrame(frame) {
        const dec = decodeMirrorEnvelope(frame);
        decoded.push(dec);
        if (dec?.type === "png") {
          stop();
          resolve();
        }
      },
    });
  });

  assert.ok(decoded.some((d) => d?.type === "meta" && d.meta.engine === "screencap" && d.meta.width === 400));
  assert.ok(decoded.some((d) => d?.type === "png" && d.height === 800));

  const inputRes = await mgr.sendInput(adbPath, "emulator-5554", { type: "tap", x: 120, y: 340 });
  assert.equal(inputRes.mode, "adb");
  const logged = await readFile(inputLog, "utf8");
  assert.ok(logged.includes("input tap 120 340"));

  const shot = await takeDeviceScreenshot(adbPath, "emulator-5554");
  assert.ok(shot.fileName.endsWith(".png"));
  assert.equal(shot.bytes.length, 32);
});

test("MirrorSessionManager streams live H.264 and sends binary control packets over scrcpy TCP sockets", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zeonest-scrcpy-live-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const fakeServerJar = join(dir, "scrcpy-server");
  await writeFile(fakeServerJar, "jar", "utf8");

  // Fake adb that records the forwarded port and launches a tiny Node TCP mock scrcpy-server on that port!
  const controlReceived: Buffer[] = [];
  let activeMockServer: ReturnType<typeof createServer> | null = null;
  t.after(() => activeMockServer?.close());

  const portFile = join(dir, "forwarded-port.txt");
  const adbPath = join(dir, "adb");
  await writeFile(
    adbPath,
    `#!/bin/sh
if [ "$1" = "-s" ]; then shift 2; fi
case "$1" in
  push)
    exit 0
    ;;
  forward)
    if [ "$2" = "--remove" ]; then exit 0; fi
    echo "$2" | sed 's/tcp://' > "${portFile}"
    exit 0
    ;;
  shell)
    sleep 5
    exit 0
    ;;
esac
exit 0
`,
    "utf8",
  );
  await chmod(adbPath, 0o755);

  const mgr = new MirrorSessionManager();
  t.after(() => mgr.stopAll());

  // Poll until fake adb writes the forwarded port, then spin up a local mock scrcpy-server on it
  const startMockWhenPortReady = async () => {
    for (let i = 0; i < 60; i += 1) {
      try {
        const raw = (await readFile(portFile, "utf8")).trim();
        const port = Number.parseInt(raw, 10);
        if (port > 0) {
          let socketCount = 0;
          activeMockServer = createServer((sock) => {
            socketCount += 1;
            if (socketCount === 1) {
              // Video socket: dummy + 64B name + 12B codec meta + config + keyframe
              const name = Buffer.alloc(64);
              name.write("MockPhone");
              const meta = Buffer.alloc(12);
              meta.writeUInt32BE(0x68323634, 0);
              meta.writeUInt32BE(720, 4);
              meta.writeUInt32BE(1280, 8);
              const cfgHdr = Buffer.alloc(12);
              cfgHdr.writeBigUInt64BE(1n << 63n, 0);
              cfgHdr.writeUInt32BE(8, 8);
              const cfgPayload = Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x1e]);
              const frameHdr = Buffer.alloc(12);
              frameHdr.writeBigUInt64BE((1n << 62n) | 16_000n, 0);
              frameHdr.writeUInt32BE(4, 8);
              const framePayload = Buffer.from([0, 0, 0, 1]);
              sock.write(Buffer.concat([Buffer.from([0]), name, meta, cfgHdr, cfgPayload, frameHdr, framePayload]));
            } else {
              // Control socket
              sock.on("data", (chunk) => controlReceived.push(chunk));
            }
          });
          await new Promise<void>((res) => activeMockServer!.listen(port, "127.0.0.1", () => res()));
          return;
        }
      } catch {
        // wait
      }
      await new Promise((r) => setTimeout(r, 30));
    }
  };

  void startMockWhenPortReady();

  const receivedTypes: string[] = [];
  const stopMirrorBox: { fn: (() => void) | null } = { fn: null };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out waiting for scrcpy mock frames")), 6000);
    stopMirrorBox.fn = mgr.startSession({
      tools: {
        adb: { path: adbPath, source: "config" },
        scrcpy: { path: "/fake/scrcpy", version: "3.1", majorVersion: 3, serverPath: fakeServerJar, source: "config" },
        issues: [],
      },
      serial: "emulator-5554",
      engine: "scrcpy",
      maxSize: 1080,
      maxFps: 30,
      bitRateMbps: 4,
      onFrame(frame) {
        const dec = decodeMirrorEnvelope(frame);
        if (dec) receivedTypes.push(dec.type);
        if (dec?.type === "h264-data") {
          clearTimeout(timer);
          resolve();
        }
      },
      onClose(err) {
        if (err) {
          clearTimeout(timer);
          reject(err);
        }
      },
    });
  });

  assert.ok(receivedTypes.includes("meta"));
  assert.ok(receivedTypes.includes("h264-config"));
  assert.ok(receivedTypes.includes("h264-data"));

  // Send control event via live scrcpy TCP control socket!
  const sendRes = await mgr.sendInput(adbPath, "emulator-5554", { type: "action", command: "rotate" });
  assert.equal(sendRes.mode, "scrcpy");
  await new Promise((r) => setTimeout(r, 50));
  const combinedControl = Buffer.concat(controlReceived);
  assert.equal(combinedControl[0], 11); // ROTATE_DEVICE

  stopMirrorBox.fn?.();
});
