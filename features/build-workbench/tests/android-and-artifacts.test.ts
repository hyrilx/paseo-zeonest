import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type { Configuration, TargetKey } from "../shared/contracts";
import { androidGradleTask, discoverAndroidBuildOutputs, extractVariantsFromGradleTasks, inspectAndroidProject, parseGradleSettings, parseLauncherActivity } from "../server/android";
import { androidInstallInvocations, parseAdbDevicesOutput } from "../server/android-sdk";
import { projectDirs, workspaceRoot } from "../server/paths";
import { Workbench, type Workspace } from "../server/workbench";

function put(file: string, body: string, executable = false) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, executable ? `#!${process.execPath}\n${body}` : body, { mode: executable ? 0o700 : 0o600 });
}

test("parseGradleSettings, inspectAndroidProject and parseLauncherActivity handle complex Kotlin DSL projects", () => {
  const root = workspaceRoot(mkdtempSync(join(tmpdir(), "zeonest-android-parse-")));
  try {
    const settings = `
      // Multi-module Android + KMP project
      include(":app")
      include(":features:alarm", ":features:task")
      /* include(":commented-out") */
      project(":custom").projectDir = file("modules/custom-app")
      pluginManagement {
        repositories { google(); mavenCentral() }
        includeBuild("plugins")
      }
      enableFeaturePreview("TYPESAFE_PROJECT_ACCESSORS")
    `;
    const parsed = parseGradleSettings(settings);
    assert.deepEqual(parsed.includedBuilds, ["plugins"]);
    assert.deepEqual(parsed.modules.map((m) => m.path), [":app", ":features:alarm", ":features:task"]);

    put(join(root, "settings.gradle.kts"), settings);
    put(join(root, "plugins/src/main/kotlin/my.android.lib.gradle.kts"), `plugins { id("com.android.kotlin.multiplatform.library") }`);
    put(join(root, "gradle/libs.versions.toml"), `[versions]\nandroid_sdk_compile = "36"\nandroid_gradle_plugin = "9.2.1"\n`);
    put(join(root, "app/build.gradle.kts"), `
      plugins { id("com.android.application") }
      android {
        namespace = "com.demo.alkaa"
        defaultConfig { applicationId = "com.demo.alkaa"; compileSdk = 36 }
        flavorDimensions += "tier"
        productFlavors {
          create("free") { dimension = "tier" }
          create("pro") { dimension = "tier" }
        }
        buildTypes {
          getByName("release") { isMinifyEnabled = true }
          create("staging") { initWith(getByName("debug")) }
        }
      }
    `);
    put(join(root, "app/src/main/AndroidManifest.xml"), `
      <manifest xmlns:android="http://schemas.android.com/apk/res/android">
        <application>
          <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
              <action android:name="android.intent.action.MAIN" />
              <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
          </activity>
        </application>
      </manifest>
    `);
    put(join(root, "features/alarm/build.gradle.kts"), `plugins { id("my.android.lib") }\nandroid { namespace = "com.demo.alarm" }`);

    const info = inspectAndroidProject(root, ".", settings);
    assert.equal(info.defaultModule, ":app");
    assert.equal(info.compileSdk, "36");
    assert.equal(info.agpVersion, "9.2.1");
    assert.equal(info.modules.length, 2);
    const app = info.modules[0]!;
    assert.equal(app.path, ":app");
    assert.equal(app.kind, "application");
    assert.equal(app.applicationId, "com.demo.alkaa");
    assert.equal(app.launcherActivity, "com.demo.alkaa.MainActivity");
    assert.deepEqual(app.variants, ["freeDebug", "freeRelease", "freeStaging", "proDebug", "proRelease", "proStaging"]);
    assert.equal(app.defaultVariant, "freeDebug");
    assert.equal(info.modules[1]?.path, ":features:alarm");
    assert.equal(info.modules[1]?.kind, "library");

    assert.equal(parseLauncherActivity(`<manifest><application><activity android:name="com.x.Splash"><intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter></activity></application></manifest>`), "com.x.Splash");
    assert.deepEqual(androidGradleTask(":app", "freeDebug", "build", "apk"), [":app:assembleFreeDebug"]);
    assert.deepEqual(androidGradleTask(":app", "proRelease", "build", "aab"), [":app:bundleProRelease"]);
    assert.deepEqual(androidGradleTask(":app", "freeDebug", "clean"), [":app:clean"]);
    assert.deepEqual(androidGradleTask(":app", "freeDebug", "sync"), ["tasks", "--all"]);

    const extracted = extractVariantsFromGradleTasks([
      ":app:assembleDebug",
      ":app:assembleStagingDebug",
      ":app:assembleDebugAndroidTest",
      ":app:bundleRelease",
      ":app:compileDebugClasses",
    ]);
    assert.deepEqual(extracted.get(":app"), ["debug", "release", "stagingDebug"]);

    const devices = parseAdbDevicesOutput(`List of devices attached\nemulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a transport_id:1\nR5CT12345              unauthorized transport_id:2\n`);
    assert.equal(devices.length, 2);
    assert.equal(devices[0]?.serial, "emulator-5554");
    assert.equal(devices[0]?.isEmulator, true);
    assert.equal(devices[0]?.state, "device");
    assert.equal(devices[1]?.state, "unauthorized");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Android build, sync, clean, run, persistent cache, and remembered APK reuse survive clean and restart", { skip: process.platform === "win32", timeout: 20_000 }, async (t: TestContext) => {
  const root = workspaceRoot(mkdtempSync(join(tmpdir(), "zeonest-android-e2e-")));
  const store = join(root, "data");
  const repo = join(root, "repo");
  const sdkRoot = join(root, "android-sdk");
  const jdk8 = join(root, "jdk8");
  const jdk17 = join(root, "jdk17");
  const adbLog = join(root, "adb.log");

  t.after(() => rmSync(root, { recursive: true, force: true }));

  // Fake JDK 8 (incompatible with Gradle 9.5.1) and JDK 17 (compatible)
  put(join(jdk8, "bin/java"), `console.log('openjdk version "1.8.0_402"');`, true);
  put(join(jdk8, "release"), `JAVA_VERSION="1.8.0_402"\n`);
  put(join(jdk17, "bin/java"), `console.log('openjdk version "17.0.21"');`, true);
  put(join(jdk17, "release"), `JAVA_VERSION="17.0.21"\n`);

  // Fake Android SDK with adb & emulator
  mkdirSync(join(sdkRoot, "platforms/android-36"), { recursive: true });
  mkdirSync(join(sdkRoot, "build-tools/36.0.0"), { recursive: true });
  put(join(sdkRoot, "platform-tools/adb"), `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(adbLog)}, JSON.stringify(args) + '\\n');
    if (args[0] === 'devices') {
      console.log('List of devices attached');
      console.log('emulator-5554\\tdevice product:sdk model:Pixel_8 device:emu transport_id:1');
    } else if (args.includes('avd') && args.includes('name')) {
      console.log('medium_phone\\nOK');
    } else if (args.includes('install')) {
      const apk = args.at(-1);
      if (!fs.existsSync(apk)) { console.error('APK missing: ' + apk); process.exit(1); }
      console.log('Performing Streamed Install\\nSuccess (' + fs.readFileSync(apk, 'utf8') + ')');
    } else if (args.includes('am') && args.includes('start')) {
      console.log('Starting: Intent { cmp=' + args.at(-1) + ' }');
    } else if (args.includes('force-stop')) {
      console.log('Force stopped');
    }
  `, true);
  put(join(sdkRoot, "emulator/emulator"), `
    if (process.argv.includes('-list-avds')) console.log('medium_phone\\npixel_tablet');
  `, true);

  // Realistic multi-module Android repo with includeBuild("plugins") and settings.gradle.kts
  put(join(repo, "settings.gradle.kts"), `
    include(":app")
    pluginManagement { includeBuild("plugins") }
  `);
  put(join(repo, "plugins/settings.gradle.kts"), `rootProject.name = "plugins"`);
  put(join(repo, "gradle/wrapper/gradle-wrapper.properties"), `distributionUrl=https\\://services.gradle.org/distributions/gradle-9.5.1-all.zip\n`);
  put(join(repo, "gradle/wrapper/gradle-wrapper.jar"), "jar");
  put(join(repo, "app/build.gradle.kts"), `
    plugins { id("com.android.application") }
    android {
      namespace = "com.demo.app"
      defaultConfig { applicationId = "com.demo.app"; compileSdk = 36 }
    }
  `);
  put(join(repo, "app/src/main/AndroidManifest.xml"), `
    <manifest xmlns:android="http://schemas.android.com/apk/res/android">
      <application>
        <activity android:name=".MainActivity">
          <intent-filter>
            <action android:name="android.intent.action.MAIN" />
            <category android:name="android.intent.category.LAUNCHER" />
          </intent-filter>
        </activity>
      </application>
    </manifest>
  `);
  put(join(repo, "gradlew"), `
    const fs = require('node:fs');
    const path = require('node:path');
    if (!process.env.ANDROID_HOME) { console.error('SDK location not found'); process.exit(2); }
    const args = process.argv.slice(2);
    if (args.includes('tasks')) {
      console.log('Build tasks\\n-----------\\napp:assembleDebug\\napp:assembleRelease\\napp:assembleStagingDebug\\napp:clean');
    } else if (args.includes(':app:clean')) {
      fs.rmSync(path.join(process.cwd(), 'app/build'), { recursive: true, force: true });
      console.log('> Task :app:clean\\nBUILD SUCCESSFUL');
    } else if (args.includes(':app:assembleDebug')) {
      const counterFile = path.join(process.cwd(), '.build-num');
      const num = fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, 'utf8')) + 1 : 1;
      fs.writeFileSync(counterFile, String(num));
      const outDir = path.join(process.cwd(), 'app/build/outputs/apk/debug');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'app-debug.apk'), 'APK-PAYLOAD-V' + num);
      fs.writeFileSync(path.join(outDir, 'output-metadata.json'), JSON.stringify({
        applicationId: 'com.demo.app',
        variantName: 'debug',
        elements: [{ outputFile: 'app-debug.apk', versionName: '1.0.' + num, versionCode: num }],
      }));
      console.log('> Task :app:assembleDebug\\nBUILD SUCCESSFUL v' + num);
    }
  `, true);

  // Notice JAVA_HOME points to incompatible JDK 8 and ANDROID_HOME is NOT set (testing auto-detection via ANDROID_SDK_ROOT/local.properties)
  put(join(repo, "local.properties"), `sdk.dir=${sdkRoot}\n`);
  const env = {
    HOME: root,
    JAVA_HOME: jdk8,
    PATH: [join(jdk8, "bin"), join(jdk17, "bin"), dirname(process.execPath)].join(delimiter),
  };

  const w = new Workbench(store, env);
  t.after(() => w.close());
  const ws: Workspace = { id: "android-ws", root: repo };

  const discovered = w.discover(ws);
  const androidTarget = discovered.targets.find((item) => item.adapter === "android");
  assert.ok(androidTarget, "Android target must be discovered immediately");
  assert.ok(!discovered.targets.some((item) => item.project === "plugins"), "includeBuild(plugins) must not be duplicated as a standalone root");
  assert.equal(androidTarget.android?.defaultModule, ":app");

  // Compatible JDK 17 must be sorted ahead of incompatible JDK 8, and Android SDK detected
  const androidKey: TargetKey = { adapter: "android", project: ".", name: "Android" };
  const toolResp = w.tools(ws, androidKey);
  assert.equal(toolResp.candidates[0]?.gradleRuntime?.status, "compatible");
  assert.equal(toolResp.candidates[0]?.androidSdk?.root, sdkRoot);
  const jdk17Tool = toolResp.candidates[0]!.id;

  const baseConfig = (action: Configuration["action"], deviceSerial?: string): Configuration => ({
    target: androidKey,
    tool: jdk17Tool,
    options: ["--offline"],
    artifacts: [],
    action,
    android: { module: ":app", variant: "debug", format: "apk", deviceSerial },
  });

  await w.verify(ws, baseConfig("build"));

  async function runAndWait(cfg: Configuration) {
    const prev = w.preview(ws, cfg);
    const started = w.start(ws, cfg, prev.fingerprint);
    assert.equal(started.kind, "started");
    for (let i = 0; i < 200; i++) {
      const d = w.detail(ws, started.run.id, 0);
      if (d.run.endedAt) return d;
      await wait(15);
    }
    assert.fail("run timed out");
  }

  // 1. Sync discovers dynamic variant stagingDebug and persists across restarts!
  const syncRes = await runAndWait(baseConfig("sync"));
  assert.equal(syncRes.run.status, "success", syncRes.run.result);
  assert.ok(w.discover(ws).targets.find((t) => t.adapter === "android")?.android?.modules[0]?.variants.includes("stagingDebug"));

  // 2. Build #1 & Build #2 produce two distinct archived APKs
  const build1 = await runAndWait(baseConfig("build"));
  assert.equal(build1.run.status, "success", build1.run.result);
  const build2 = await runAndWait(baseConfig("build"));
  assert.equal(build2.run.status, "success", build2.run.result);

  const artifactsAfterBuilds = w.artifactsList(ws);
  assert.equal(artifactsAfterBuilds.length, 2);
  assert.equal(artifactsAfterBuilds[0]?.versionName, "1.0.2");
  assert.equal(artifactsAfterBuilds[1]?.versionName, "1.0.1");
  assert.ok(artifactsAfterBuilds[0]?.storedPath && existsSync(artifactsAfterBuilds[0].storedPath));
  assert.ok(artifactsAfterBuilds[1]?.storedPath && existsSync(artifactsAfterBuilds[1].storedPath));

  // 3. Clean wipes app/build, but remembered APKs remain intact and reusable!
  const cleanRes = await runAndWait(baseConfig("clean"));
  assert.equal(cleanRes.run.status, "success", cleanRes.run.result);
  assert.equal(existsSync(join(repo, "app/build/outputs/apk/debug/app-debug.apk")), false);

  const artifactsAfterClean = w.artifactsList(ws);
  assert.equal(artifactsAfterClean.every((a) => a.exists), true, "archived APKs survive clean");

  // 4. Directly install & launch the OLDER v1 APK without rebuilding!
  const devSnap = await w.androidDevices(ws);
  assert.equal(devSnap.devices[0]?.serial, "emulator-5554");
  assert.equal(devSnap.devices[0]?.avdName, "medium_phone");
  assert.deepEqual(devSnap.avds, ["medium_phone", "pixel_tablet"]);

  const v1Id = artifactsAfterClean[1]!.id;
  const installOld = w.artifactInstall(ws, v1Id, "emulator-5554", true);
  let installDetail = w.detail(ws, installOld.run.id, 0);
  for (let i = 0; i < 200 && !installDetail.run.endedAt; i++) {
    await wait(15);
    installDetail = w.detail(ws, installOld.run.id, 0);
  }
  assert.equal(installDetail.run.status, "success", installDetail.run.result);
  const installLogs = installDetail.rows.map((r) => r.text).join("");
  assert.match(installLogs, /APK-PAYLOAD-V1/u, "must install archived V1 payload");
  assert.match(installLogs, /com\.demo\.app\/com\.demo\.app\.MainActivity/u, "must launch MainActivity");

  // 5. Full Build + Run builds V3, archives it, installs & launches on emulator-5554
  const runRes = await runAndWait(baseConfig("run", "emulator-5554"));
  assert.equal(runRes.run.status, "success", runRes.run.result);
  const runLogs = runRes.rows.map((r) => r.text).join("");
  assert.match(runLogs, /APK-PAYLOAD-V3/u);
  assert.match(runLogs, /com\.demo\.app\/com\.demo\.app\.MainActivity/u);

  // 6. Stop app via ADB, pin & delete artifacts
  const stopRes = await w.androidStopApp(ws, "emulator-5554", "com.demo.app");
  assert.equal(stopRes.stopped, true);
  assert.match(readFileSync(adbLog, "utf8"), /force-stop.*com\.demo\.app/u);

  const pinned = w.artifactUpdate(ws, v1Id, { pinned: true, note: "QA baseline" });
  assert.equal(pinned.find((a) => a.id === v1Id)?.pinned, true);
  assert.equal(pinned.find((a) => a.id === v1Id)?.note, "QA baseline");

  const deletedTarget = pinned[0]!;
  const storedToClean = deletedTarget.storedPath!;
  w.artifactDelete(ws, deletedTarget.id);
  assert.equal(existsSync(storedToClean), false, "deleting remembered artifact cleans up archived file");

  // 7. Reopening Workbench preserves synced variants, verified tools, and remembered artifacts!
  await w.close();
  const reopened = new Workbench(store, env);
  t.after(() => reopened.close());
  const reopenedAndroid = reopened.discover(ws).targets.find((item) => item.adapter === "android");
  assert.ok(reopenedAndroid?.android?.syncedAt);
  assert.ok(reopenedAndroid?.android?.modules[0]?.variants.includes("stagingDebug"));
  assert.equal(reopened.artifactsList(ws).some((a) => a.id === v1Id && a.pinned && a.exists), true);
  assert.ok(reopened.tools(ws, androidKey).candidates[0]?.version, "verified tool version persists across restarts");
});

test("Android convention plugins, version catalogs, namespace resolution, flavors, AAR outputs, and smart projectDirs", () => {
  const root = workspaceRoot(mkdtempSync(join(tmpdir(), "zeonest-android-general-")));
  try {
    const settings = `
      include(":app", ":lib-ui", ":jvm-core")
      pluginManagement { includeBuild("build-logic") }
    `;
    put(join(root, "settings.gradle.kts"), settings);
    // Class-based Now-in-Android style convention plugin + build-logic/convention/build.gradle.kts mentioning com.android.library
    put(join(root, "build-logic/convention/build.gradle.kts"), `
      dependencies { compileOnly("com.android.library:com.android.library.gradle.plugin:8.7.0") }
      gradlePlugin {
        plugins {
          register("androidApp") {
            id = "acme.android.app"
            implementationClass = "com.acme.buildlogic.AndroidAppConventionPlugin"
          }
        }
      }
    `);
    put(join(root, "build-logic/convention/src/main/kotlin/com/acme/buildlogic/AndroidAppConventionPlugin.kt"), `
      package com.acme.buildlogic
      class AndroidAppConventionPlugin {
        fun apply() { pluginManager.apply("com.android.application") }
      }
    `);
    // Version catalog with custom plugin alias names
    put(join(root, "gradle/libs.versions.toml"), `
      [plugins]
      acme-app = { id = "acme.android.app", version = "unspecified" }
      custom-agp-lib = { id = "com.android.library", version = "8.7.0" }
    `);
    // App module uses catalog alias for class-based convention plugin, and namespace differs from applicationId
    put(join(root, "app/build.gradle.kts"), `
      plugins { alias(libs.plugins.acme.app) }
      android {
        namespace = "com.acme.app.ns"
        defaultConfig { applicationId = "com.acme.app.prod" }
      }
    `);
    put(join(root, "app/src/main/AndroidManifest.xml"), `
      <manifest xmlns:android="http://schemas.android.com/apk/res/android">
        <application>
          <activity android:name=".HomeActivity">
            <intent-filter>
              <action android:name="android.intent.action.MAIN" />
              <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
          </activity>
        </application>
      </manifest>
    `);
    // Library module uses custom catalog alias
    put(join(root, "lib-ui/build.gradle.kts"), `
      plugins { alias(libs.plugins.custom.agp.lib) }
    `);
    // Pure JVM module contains the word "build" and must NOT be misclassified as Android!
    put(join(root, "jvm-core/build.gradle.kts"), `
      plugins { kotlin("jvm") }
      tasks.register("buildReport") {}
    `);

    const info = inspectAndroidProject(root, ".", settings);
    assert.deepEqual(info.modules.map((m) => [m.path, m.kind]), [
      [":app", "application"],
      [":lib-ui", "library"],
    ]);
    const app = info.modules[0]!;
    assert.equal(app.launcherActivity, "com.acme.app.ns.HomeActivity");
    // Launch intent with suffixed applicationId uses resolved namespace class name
    const steps = androidInstallInvocations({
      adbPath: "/usr/bin/adb",
      sdkRoot: "/sdk",
      cwd: root,
      deviceSerial: "emulator-5554",
      apkPath: "/tmp/app.apk",
      applicationId: "com.acme.app.prod.debug",
      launcherActivity: app.launcherActivity,
      launchApp: true,
      env: {},
    });
    assert.equal(steps[1]?.args.at(-1), "com.acme.app.prod.debug/com.acme.app.ns.HomeActivity");

    // Root-module Android tasks extraction
    const rootVariants = extractVariantsFromGradleTasks([":assembleDebug", ":bundleRelease"]);
    assert.deepEqual(rootVariants.get(":"), ["debug", "release"]);

    // Flavor path matching without output-metadata.json + Library AAR discovery
    put(join(root, "app/build/outputs/apk/staging/debug/app-staging-debug.apk"), "apk");
    const flavorApks = discoverAndroidBuildOutputs(root, "app", "stagingDebug", "apk");
    assert.equal(flavorApks.length, 1);
    assert.equal(flavorApks[0]?.name, "app-staging-debug.apk");

    put(join(root, "lib-ui/build/outputs/aar/lib-ui-debug.aar"), "aar");
    const aars = discoverAndroidBuildOutputs(root, "lib-ui", "debug", "aar");
    assert.equal(aars.length, 1);
    assert.equal(aars[0]?.kind, "aar");

    // Smart projectDirs: discovers monorepo src/web & docs/ while skipping module src/ and fixtures/
    put(join(root, "src/web/package.json"), `{"name":"web"}`);
    put(join(root, "docs/package.json"), `{"name":"docs"}`);
    put(join(root, "app/src/main/java/com/acme/deep/File.java"), "class File {}");
    put(join(root, "tests/fixtures/fake/package.json"), `{"name":"fake"}`);
    const scanned = projectDirs(root);
    assert.ok(scanned.dirs.includes("src/web"), "monorepo src/web must be scanned");
    assert.ok(scanned.dirs.includes("docs"), "docs subproject must be scanned");
    assert.ok(!scanned.dirs.includes("app/src"), "sub-module src/ must be skipped");
    assert.ok(!scanned.dirs.includes("tests/fixtures"), "fixtures/ must be skipped");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
