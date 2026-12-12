import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { LogcatStreamEvent } from "../shared/contracts";
import {
  browseHostDirectory,
  deleteRemotePaths,
  downloadBytesFromDevice,
  downloadDeviceFileToHost,
  formatHexDump,
  listRemoteDirectory,
  normalizeRemotePath,
  parseLsOutput,
  previewRemoteFile,
  uploadBytesToDevice,
  uploadHostFileToDevice,
} from "../server/explorer";
import { clearDeviceLogcat, LogcatStreamController } from "../server/logcat";

async function makeFakeAdb(dir: string, rootFsDir: string): Promise<string> {
  const adbPath = join(dir, "adb");
  const script = `#!/bin/sh
ROOT="${rootFsDir}"
if [ "$1" = "-s" ]; then
  shift 2
fi
cmd="$1"
shift
case "$cmd" in
  logcat)
    for arg in "$@"; do
      if [ "$arg" = "-c" ]; then
        echo "cleared" > "${dir}/logcat-cleared.flag"
        exit 0
      fi
    done
    echo "--------- beginning of main"
    echo "12-12 10:20:30.100 u0_a1 2001 2005 I AppMain : Boot completed"
    echo "12-12 10:20:30.200 u0_a1 2001 2006 E AppNet  : Connection refused"
    sleep 5
    exit 0
    ;;
  push)
    src="$1"
    dst="$2"
    target="$ROOT$dst"
    mkdir -p "$(dirname "$target")"
    cp "$src" "$target"
    echo "1 file pushed."
    exit 0
    ;;
  pull)
    src="$1"
    dst="$2"
    cp "$ROOT$src" "$dst"
    echo "1 file pulled."
    exit 0
    ;;
  exec-out)
    if [ "$1" = "cat" ]; then
      cat "$ROOT$2"
      exit 0
    fi
    if [ "$1" = "sh" ] && [ "$2" = "-c" ]; then
      # Re-map /sdcard or /data paths to $ROOT
      mapped=$(echo "$3" | sed "s|'/sdcard|'$ROOT/sdcard|g; s|'/data|'$ROOT/data|g")
      sh -c "$mapped"
      exit $?
    fi
    exit 1
    ;;
  shell)
    raw="$*"
    case "$raw" in
      *ps*)
        echo "PID USER NAME"
        echo "2001 u0_a1 com.acme.wallet"
        exit 0
        ;;
      *ls\\ -la*)
        echo "total 16"
        echo "drwxrwx--x 2 shell shell 4096 2025-12-12 10:00 subdir"
        echo "lrwxrwxrwx 1 root  root    12 2025-12-12 10:00 link -> /data/local/tmp"
        echo "-rw-r--r-- 1 shell shell   24 2025-12-12 10:01 notes.txt"
        echo "-rw-r--r-- 1 shell shell   10 2025-12-12 10:02 .hidden"
        exit 0
        ;;
      *stat\\ -c*)
        mapped=$(echo "$raw" | sed "s|'/sdcard|'$ROOT/sdcard|g; s|'/data|'$ROOT/data|g")
        # macOS stat doesn't have -c, fall back to wc -c
        file=$(echo "$raw" | sed -E "s/.*'([^']+)'.*/\\1/")
        wc -c < "$ROOT$file"
        exit 0
        ;;
      *rm\\ -rf*)
        echo "$raw" > "${dir}/last-rm.txt"
        exit 0
        ;;
    esac
    exit 0
    ;;
esac
exit 0
`;
  await writeFile(adbPath, script, "utf8");
  await chmod(adbPath, 0o755);
  return adbPath;
}

test("LogcatStreamController micro-batches entries, resolves process packages, and stops cleanly", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zeonest-logcat-test-"));
  const fsDir = join(dir, "device-fs");
  await mkdir(fsDir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));

  const adbPath = await makeFakeAdb(dir, fsDir);
  const events: LogcatStreamEvent[] = [];

  await new Promise<void>((resolve) => {
    const controller = new LogcatStreamController({
      adbPath,
      serial: "emulator-5554",
      onEvent(ev) {
        events.push(ev);
        const total = events
          .filter((e): e is Extract<LogcatStreamEvent, { kind: "batch" }> => e.kind === "batch")
          .reduce((sum, e) => sum + e.entries.length, 0);
        if (total >= 2) {
          controller.stop();
          resolve();
        }
      },
    });
    controller.start();
  });

  const entries = events
    .filter((e): e is Extract<LogcatStreamEvent, { kind: "batch" }> => e.kind === "batch")
    .flatMap((e) => e.entries);
  assert.equal(entries.length, 2);
  assert.equal(entries[0]?.tag, "AppMain");
  assert.equal(entries[1]?.level, "E");
  assert.equal(entries[1]?.message, "Connection refused");

  await clearDeviceLogcat(adbPath, "emulator-5554", ["main"]);
  assert.equal((await readFile(join(dir, "logcat-cleared.flag"), "utf8")).trim(), "cleared");
});

test("Explorer parses ls output, guards protected paths, previews text/image/hex, and transfers bytes/host files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zeonest-explorer-test-"));
  const fsDir = join(dir, "device-fs");
  const sdcard = join(fsDir, "sdcard");
  const hostDir = join(dir, "host");
  await mkdir(sdcard, { recursive: true });
  await mkdir(hostDir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));

  await writeFile(join(sdcard, "notes.txt"), "hello android\nline 2\n", "utf8");
  await writeFile(join(sdcard, "icon.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3]));
  await writeFile(join(sdcard, "blob.bin"), Buffer.from([0x00, 0x01, 0x7f, 0x41, 0x42, 0x43, 0x00, 0xff]));

  const adbPath = await makeFakeAdb(dir, fsDir);

  // Path normalization and sandbox protection
  assert.equal(normalizeRemotePath("/sdcard//Download/../notes.txt"), "/sdcard/notes.txt");
  assert.throws(() => normalizeRemotePath("../escape", "com.acme.app"));

  // List directory + hidden filtering
  const listed = await listRemoteDirectory(adbPath, "emulator-5554", "/sdcard", { showHidden: false });
  assert.equal(listed.entries.length, 3);
  assert.equal(listed.entries[0]?.kind, "directory");
  assert.equal(listed.entries[1]?.kind, "symlink");
  assert.equal(listed.entries[1]?.symlinkTarget, "/data/local/tmp");
  assert.equal(listed.entries[2]?.name, "notes.txt");

  const withHidden = parseLsOutput(
    "-rw-r--r-- 1 shell shell 10 2025-12-12 10:02 .hidden\n",
    "/sdcard",
    { showHidden: true },
  );
  assert.equal(withHidden.length, 1);
  assert.equal(withHidden[0]?.isHidden, true);

  // Preview text, image, binary hex
  const textPrev = await previewRemoteFile(adbPath, "emulator-5554", "/sdcard/notes.txt");
  assert.equal(textPrev.previewKind, "text");
  assert.equal(textPrev.text, "hello android\nline 2\n");

  const imgPrev = await previewRemoteFile(adbPath, "emulator-5554", "/sdcard/icon.png");
  assert.equal(imgPrev.previewKind, "image");
  assert.equal(imgPrev.mimeType, "image/png");
  assert.ok(imgPrev.base64 && imgPrev.base64.length > 0);

  const hexPrev = await previewRemoteFile(adbPath, "emulator-5554", "/sdcard/blob.bin");
  assert.equal(hexPrev.previewKind, "hex");
  assert.ok(hexPrev.hexLines && hexPrev.hexLines[0]?.includes("00 01 7f 41 42 43"));

  // Upload bytes & download bytes
  const upRes = await uploadBytesToDevice(
    adbPath,
    "emulator-5554",
    "/sdcard",
    "uploaded.txt",
    new TextEncoder().encode("from-browser"),
  );
  assert.equal(upRes.remotePath, "/sdcard/uploaded.txt");
  assert.equal(await readFile(join(sdcard, "uploaded.txt"), "utf8"), "from-browser");

  const downRes = await downloadBytesFromDevice(adbPath, "emulator-5554", "/sdcard/uploaded.txt");
  assert.equal(new TextDecoder().decode(downRes.bytes), "from-browser");

  // Upload from host & download to host + host directory browser
  const hostSrc = join(hostDir, "sample.json");
  await writeFile(hostSrc, "{\"ok\":true}", "utf8");
  const upHost = await uploadHostFileToDevice(adbPath, "emulator-5554", "/sdcard", hostSrc);
  assert.equal(upHost.remotePath, "/sdcard/sample.json");

  const downHost = await downloadDeviceFileToHost(adbPath, "emulator-5554", "/sdcard/sample.json", hostDir, {
    fileName: "exported.json",
  });
  assert.equal(await readFile(downHost.hostPath, "utf8"), "{\"ok\":true}");

  const hostBrowse = await browseHostDirectory(hostDir);
  assert.ok(hostBrowse.entries.some((e) => e.name === "exported.json"));

  // Protected root delete is blocked
  await assert.rejects(() => deleteRemotePaths(adbPath, "emulator-5554", ["/sdcard"]), /禁止删除/u);

  // Hex dump helper
  assert.equal(formatHexDump(new Uint8Array([0x41, 0x42])).length, 1);
});
