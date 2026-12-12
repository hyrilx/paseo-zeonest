import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listAndroidDevices, listDeviceProcesses, parseAdbDevicesOutput, parseProcessList } from "../server/devices";
import { WorkbenchStateStore } from "../server/state-store";
import { parseSafeArgs, posixSingleQuote, probeTools } from "../server/tools";

async function makeFakeExecutable(dir: string, name: string, script: string): Promise<string> {
  const filePath = join(dir, name);
  await writeFile(filePath, `#!/bin/sh\n${script}\n`, "utf8");
  await chmod(filePath, 0o755);
  return filePath;
}

test("parseSafeArgs and posixSingleQuote prevent shell injection and handle quoting", () => {
  assert.deepEqual(parseSafeArgs("--stay-awake --window-title \"My Phone\" --max-size=1280"), [
    "--stay-awake",
    "--window-title",
    "My Phone",
    "--max-size=1280",
  ]);
  assert.throws(() => parseSafeArgs("--unterminated \"quote"));
  assert.throws(() => parseSafeArgs("foo\nbar"));
  assert.equal(posixSingleQuote("/sdcard/it's a file.txt"), "'/sdcard/it'\\''s a file.txt'");
  assert.throws(() => posixSingleQuote("/sdcard/bad\0path"));
});

test("WorkbenchStateStore writes atomically, persists updates, and rejects symlinked state files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zeonest-android-state-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const statePath = join(dir, "state.json");
  const store = new WorkbenchStateStore(statePath);
  const initial = await store.read();
  assert.equal(initial.version, 1);
  assert.equal(initial.mirrorDocked, false);

  const updated = await store.update({
    lastDeviceSerial: "emulator-5554",
    mirrorDocked: true,
    logcatPresets: [{ id: "p1", name: "Errors", query: "level:error" }],
  });
  assert.equal(updated.lastDeviceSerial, "emulator-5554");
  assert.equal(updated.mirrorDocked, true);
  assert.equal(updated.logcatPresets.length, 1);

  const reloaded = await store.read();
  assert.deepEqual(reloaded, updated);

  // Corrupt JSON falls back cleanly
  await writeFile(statePath, "{corrupt json", "utf8");
  const recovered = await store.read();
  assert.equal(recovered.lastDeviceSerial, undefined);

  // Symlink state file is rejected on write
  const target = join(dir, "outside.json");
  const linkPath = join(dir, "linked-state.json");
  await writeFile(target, "{}", "utf8");
  await symlink(target, linkPath);
  const linkStore = new WorkbenchStateStore(linkPath);
  await assert.rejects(() => linkStore.update({ mirrorDocked: true }), /符号链接/u);
});

test("probeTools, listAndroidDevices, and listDeviceProcesses work with fake SDK + scrcpy binaries", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zeonest-android-sdk-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const sdkDir = join(dir, "sdk");
  const platformTools = join(sdkDir, "platform-tools");
  const emulatorDir = join(sdkDir, "emulator");
  const binDir = join(dir, "bin");
  const shareScrcpy = join(dir, "share", "scrcpy");
  await mkdir(platformTools, { recursive: true });
  await mkdir(emulatorDir, { recursive: true });
  await mkdir(binDir, { recursive: true });
  await mkdir(shareScrcpy, { recursive: true });
  await writeFile(join(shareScrcpy, "scrcpy-server"), "fake-dex-jar", "utf8");

  await makeFakeExecutable(
    platformTools,
    "adb",
    `
case "$1" in
  version)
    echo "Android Debug Bridge version 1.0.41"
    echo "Version 37.0.3-16887417"
    exit 0
    ;;
  devices)
    echo "List of devices attached"
    echo "emulator-5554          device product:sdk_gphone64_arm64 model:Pixel_8_API_35 device:emu64a transport_id:1"
    echo "192.168.1.50:5555      offline transport_id:2"
    exit 0
    ;;
  -s)
    serial="$2"
    shift 2
    case "$1" in
      emu)
        echo "medium_phone"
        echo "OK"
        exit 0
        ;;
      shell)
        shift
        cmd="$*"
        case "$cmd" in
          *getprop*)
            echo "15"
            echo "---SEP---"
            echo "35"
            echo "---SEP---"
            echo "arm64-v8a"
            echo "---SEP---"
            echo "Physical size: 1080x2400"
            echo "---SEP---"
            echo "  level: 87"
            exit 0
            ;;
          *ps*)
            echo "PID USER NAME"
            echo "1234 u0_a190 com.example.demo"
            echo "5678 system system_server"
            exit 0
            ;;
        esac
        ;;
    esac
    ;;
esac
exit 0
`,
  );

  await makeFakeExecutable(
    emulatorDir,
    "emulator",
    `
if [ "$1" = "-list-avds" ]; then
  echo "medium_phone"
  echo "tablet_api35"
fi
`,
  );

  await makeFakeExecutable(
    binDir,
    "scrcpy",
    `
if [ "$1" = "--version" ]; then
  echo "scrcpy 3.1 <https://github.com/Genymobile/scrcpy>"
fi
`,
  );

  const env: NodeJS.ProcessEnv = {
    PATH: binDir,
    HOME: dir,
    ANDROID_HOME: sdkDir,
  };

  const tools = await probeTools(env);
  assert.equal(tools.adb?.version, "37.0.3-16887417");
  assert.equal(tools.scrcpy?.version, "3.1");
  assert.equal(tools.scrcpy?.majorVersion, 3);
  assert.equal(tools.scrcpy?.serverPath, join(shareScrcpy, "scrcpy-server"));
  assert.equal(tools.issues.length, 0);

  const list = await listAndroidDevices(tools, env);
  assert.equal(list.devices.length, 2);
  const emu = list.devices[0];
  assert.equal(emu?.serial, "emulator-5554");
  assert.equal(emu?.model, "Pixel 8 API 35");
  assert.equal(emu?.avdName, "medium_phone");
  assert.equal(emu?.androidVersion, "15");
  assert.equal(emu?.apiLevel, "35");
  assert.equal(emu?.resolution, "1080x2400");
  assert.equal(emu?.batteryLevel, 87);
  assert.equal(list.devices[1]?.isWireless, true);
  assert.deepEqual(list.avds, ["medium_phone", "tablet_api35"]);

  const procs = await listDeviceProcesses(tools.adb!.path, "emulator-5554", env);
  assert.equal(procs.length, 2);
  assert.equal(procs[0]?.pid, 1234);
  assert.equal(procs[0]?.name, "com.example.demo");

  // Direct parser unit checks
  assert.equal(parseAdbDevicesOutput("List of devices attached\nabc123 unauthorized\n").length, 1);
  assert.equal(parseProcessList("USER PID PPID NAME\nu0_a1 42 1 com.foo\n")[0]?.pid, 42);
});
