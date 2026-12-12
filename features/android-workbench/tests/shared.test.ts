import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_LOGCAT_STYLE, DEFAULT_WORKBENCH_STATE, logcatStyleSchema } from "../shared/contracts";
import {
  applyDensityPreset,
  findMatchingEntryIndices,
  formatLogcatEntryText,
  matchesLogcatEntry,
  parseLogcatLine,
  parseLogcatQuery,
  splitHighlightSpans,
  tagHashColor,
} from "../shared/logcat";
import {
  bytesToBase64,
  decodeMirrorEnvelope,
  encodeH264Config,
  encodeH264Data,
  encodeMirrorMeta,
  encodePngFrame,
  extractAvcCodecString,
  readPngDimensions,
} from "../shared/mirror-protocol";
import { DEFAULT_PREFERENCES, preferencesSchema } from "../shared/settings";

test("preferences & workbench state parse cleanly from empty objects", () => {
  assert.deepEqual(preferencesSchema.parse({}), DEFAULT_PREFERENCES);
  assert.equal(DEFAULT_PREFERENCES.mirrorMaxSize, 1080);
  assert.equal(DEFAULT_PREFERENCES.defaultMirrorEngine, "auto");
  assert.equal(DEFAULT_WORKBENCH_STATE.version, 1);
  assert.deepEqual(logcatStyleSchema.parse({}), DEFAULT_LOGCAT_STYLE);
});

test("parseLogcatLine handles threadtime+uid, threadtime, epoch, brief, and banner lines", () => {
  assert.equal(parseLogcatLine("--------- beginning of main", 1), null);
  assert.equal(parseLogcatLine("", 1), null);

  const procs = { 4321: "com.example.shop" };
  const uidLine = parseLogcatLine("12-12 10:23:45.123 u0_a192 4321 4355 W OkHttp  : Slow request 420ms", 1, procs);
  assert.ok(uidLine);
  assert.equal(uidLine.timestamp, "12-12 10:23:45.123");
  assert.equal(uidLine.uid, "u0_a192");
  assert.equal(uidLine.pid, 4321);
  assert.equal(uidLine.tid, 4355);
  assert.equal(uidLine.packageName, "com.example.shop");
  assert.equal(uidLine.level, "W");
  assert.equal(uidLine.tag, "OkHttp");
  assert.equal(uidLine.message, "Slow request 420ms");

  const plainLine = parseLogcatLine("12-12 10:23:46.001  1200  1205 F CrashHandler: Fatal exception", 2);
  assert.ok(plainLine);
  assert.equal(plainLine.level, "A");
  assert.equal(plainLine.tag, "CrashHandler");

  const epochLine = parseLogcatLine("1733999025.500 10088 4321 4321 I MainActivity: Resumed", 3, procs);
  assert.ok(epochLine);
  assert.equal(epochLine.epochMs, 1733999025500);
  assert.equal(epochLine.packageName, "com.example.shop");

  const briefLine = parseLogcatLine("E/SQLiteLog( 999): (1) no such table", 4);
  assert.ok(briefLine);
  assert.equal(briefLine.level, "E");
  assert.equal(briefLine.pid, 999);
  assert.equal(briefLine.tag, "SQLiteLog");
});

test("Android Studio structured Logcat query filtering supports package, tag, level, pid, regex, negation, and quotes", () => {
  const e1 = parseLogcatLine("12-12 10:00:01.000 u0_a1 100 101 I AuthRepo: Login success user=alice", 1, {
    100: "com.acme.app",
  })!;
  const e2 = parseLogcatLine("12-12 10:00:02.000 u0_a2 200 201 E NetworkClient: HTTP 500 timeout", 2, {
    200: "com.other.svc",
  })!;
  const e3 = parseLogcatLine("12-12 10:00:03.000 u0_a1 100 105 W \"My Tag\": Retry #2", 3, {
    100: "com.acme.app",
  })!;

  const q1 = parseLogcatQuery("package:com.acme.app level:warn");
  assert.equal(matchesLogcatEntry(e1, q1), false);
  assert.equal(matchesLogcatEntry(e2, q1), false);
  assert.equal(matchesLogcatEntry(e3, q1), true);

  const q2 = parseLogcatQuery("tag~:^Network|Auth -timeout");
  assert.equal(matchesLogcatEntry(e1, q2), true);
  assert.equal(matchesLogcatEntry(e2, q2), false);

  const q3 = parseLogcatQuery("pid:200 message:500");
  assert.equal(matchesLogcatEntry(e2, q3), true);
  assert.equal(matchesLogcatEntry(e1, q3), false);

  const badRegex = parseLogcatQuery("tag~:[unclosed");
  assert.ok(badRegex.regexError);
  assert.equal(matchesLogcatEntry(e1, badRegex), false);

  const search = findMatchingEntryIndices([e1, e2, e3], "HTTP 500");
  assert.deepEqual(search.indices, [1]);

  const spans = splitHighlightSpans("Error: timeout at timeout", "timeout");
  assert.deepEqual(spans, [
    { text: "Error: ", matched: false },
    { text: "timeout", matched: true },
    { text: " at ", matched: false },
    { text: "timeout", matched: true },
  ]);
});

test("Logcat style density presets, export formatter, and deterministic tag color", () => {
  const compact = applyDensityPreset(DEFAULT_LOGCAT_STYLE, "compact");
  assert.equal(compact.showPidTid, false);
  assert.equal(compact.showPackage, false);
  assert.equal(compact.lineSpacing, "tight");

  const entry = parseLogcatLine("12-12 11:22:33.444 u0_a1 555 556 D Sync: Done", 1, { 555: "com.test" })!;
  const text = formatLogcatEntryText(entry, DEFAULT_LOGCAT_STYLE);
  assert.ok(text.includes("11:22:33.444"));
  assert.ok(text.includes("555-556"));
  assert.ok(text.includes("com.test"));
  assert.ok(text.includes("Done"));

  assert.equal(tagHashColor("ActivityManager", true), tagHashColor("ActivityManager", true));
  assert.notEqual(tagHashColor("ActivityManager", true), tagHashColor("ActivityManager", false));
});

test("mirror binary envelope round-trips meta, H.264 config/data, PNG frames, and extracts SPS codec", () => {
  const metaBuf = encodeMirrorMeta({ kind: "meta", engine: "scrcpy", codec: "h264", width: 1080, height: 2400 });
  const metaDec = decodeMirrorEnvelope(metaBuf);
  assert.equal(metaDec?.type, "meta");
  assert.equal(metaDec?.meta.width, 1080);

  // Sample Annex-B SPS NAL (00 00 00 01 67 64 00 2A ...)
  const sps = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x2a, 0xac, 0xd9]);
  assert.equal(extractAvcCodecString(sps), "avc1.64002A");

  const cfgBuf = encodeH264Config(720, 1280, sps);
  const cfgDec = decodeMirrorEnvelope(cfgBuf);
  assert.equal(cfgDec?.type, "h264-config");
  assert.equal(cfgDec?.width, 720);
  assert.equal(cfgDec?.height, 1280);
  assert.deepEqual(cfgDec?.payload, sps);

  const dataBuf = encodeH264Data(true, 123456, new Uint8Array([1, 2, 3, 4]));
  const dataDec = decodeMirrorEnvelope(dataBuf);
  assert.equal(dataDec?.type, "h264-data");
  assert.equal(dataDec?.keyFrame, true);
  assert.equal(dataDec?.ptsMs, 123456);
  assert.deepEqual(dataDec?.payload, new Uint8Array([1, 2, 3, 4]));

  // Minimal PNG header with 320x480 IHDR
  const fakePng = new Uint8Array(24);
  fakePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  fakePng[18] = 0x01;
  fakePng[19] = 0x40; // 320
  fakePng[22] = 0x01;
  fakePng[23] = 0xe0; // 480
  assert.deepEqual(readPngDimensions(fakePng), { width: 320, height: 480 });

  const pngBuf = encodePngFrame(320, 480, fakePng);
  const pngDec = decodeMirrorEnvelope(pngBuf);
  assert.equal(pngDec?.type, "png");
  assert.equal(pngDec?.width, 320);
  assert.equal(pngDec?.height, 480);

  assert.equal(bytesToBase64(new Uint8Array([72, 101, 108, 108, 111])), "SGVsbG8=");
});
