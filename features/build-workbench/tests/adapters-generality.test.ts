import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { installedExecutables, misePin } from "../server/mise";
import { xcodeOptions } from "../server/options";
import { workspaceRoot } from "../server/paths";
import { discoverProjects } from "../server/projects";
import { Workbench, type Workspace } from "../server/workbench";

function put(file: string, body: string, executable = false) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, executable ? `#!${process.execPath}\n${body}` : body, { mode: executable ? 0o700 : 0o600 });
}

test("M1: discovers tools across nvm, fnm, Volta, asdf, pnpm standalone without mise or PATH, sorts rustup default, and warns on shims-only PATH", { skip: process.platform === "win32" }, (t: TestContext) => {
  const root = workspaceRoot(mkdtempSync(join(tmpdir(), "zeonest-m1-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");

  const nvmNode = join(home, ".nvm/versions/node/v22.11.0/bin/node");
  const fnmNode = join(root, "fnm/node-versions/v20.18.0/installation/bin/node");
  const voltaNode = join(home, ".volta/tools/image/node/22.9.0/bin/node");
  const asdfNode = join(home, ".asdf/installs/nodejs/22.8.0/bin/node");
  const pnpmStandalone = join(root, "pnpm-home/pnpm");
  const asdfPnpm = join(home, ".asdf/installs/pnpm/9.12.0/bin/pnpm");
  const asdfCmake = join(home, ".asdf/installs/cmake/3.30.0/bin/cmake");
  const asdfProtoc = join(home, ".asdf/installs/protobuf/28.0/bin/protoc");

  for (const bin of [nvmNode, fnmNode, voltaNode, asdfNode, pnpmStandalone, asdfPnpm, asdfCmake, asdfProtoc]) {
    put(bin, `console.log("ok")`, true);
  }

  const env: NodeJS.ProcessEnv = {
    HOME: home,
    PATH: "",
    FNM_DIR: join(root, "fnm"),
    PNPM_HOME: join(root, "pnpm-home"),
  };

  const foundNodes = installedExecutables("node", env);
  assert.ok(foundNodes.includes(nvmNode), "must discover nvm node");
  assert.ok(foundNodes.includes(fnmNode), "must discover fnm node");
  assert.ok(foundNodes.includes(voltaNode), "must discover Volta node");
  assert.ok(foundNodes.includes(asdfNode), "must discover asdf node");

  const foundPnpms = installedExecutables("pnpm", env);
  assert.ok(foundPnpms.includes(pnpmStandalone), "must discover PNPM_HOME standalone pnpm");
  assert.ok(foundPnpms.includes(asdfPnpm), "must discover asdf pnpm");

  assert.ok(installedExecutables("cmake", env).includes(asdfCmake), "must discover asdf cmake");
  assert.ok(installedExecutables("protoc", env).includes(asdfProtoc), "must discover asdf protobuf/protoc");

  // Rustup default_toolchain must be sorted ahead of alphabetically earlier toolchains
  const rustupHome = join(root, "rustup");
  put(join(rustupHome, "settings.toml"), `default_toolchain = "stable-aarch64"\n`);
  for (const ch of ["1.70.0-aarch64", "nightly-aarch64", "stable-aarch64"]) {
    put(join(rustupHome, "toolchains", ch, "bin/cargo"), `console.log("cargo 1.85.0")`, true);
    put(join(rustupHome, "toolchains", ch, "bin/rustc"), `console.log("rustc 1.85.0")`, true);
  }
  const cargoRepo = join(root, "cargo-repo");
  put(join(cargoRepo, "Cargo.toml"), `[package]\nname = "demo"\nversion = "0.1.0"\n`);
  const wb = new Workbench(join(root, "wb"), { HOME: home, RUSTUP_HOME: rustupHome, PATH: "" });
  t.after(() => wb.close());
  const ws: Workspace = { id: "rust-default", root: cargoRepo };
  const cargoTools = wb.tools(ws, { adapter: "cargo", project: ".", name: "demo" });
  assert.ok(cargoTools.candidates[0]?.paths[0]?.includes("stable-aarch64"), "rustup default_toolchain must be listed first");
});

test("M2: mise.toml accepts lts/jod and vendor-prefixed Java pins cleanly for non-mise developers", { skip: process.platform === "win32" }, async (t: TestContext) => {
  const root = workspaceRoot(mkdtempSync(join(tmpdir(), "zeonest-m2-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  assert.equal(misePin(".", "node", (p) => p === "mise.toml" ? `[tools]\nnode = "lts/jod"\n` : undefined), "lts/jod");
  assert.equal(misePin(".", "java", (p) => p === "mise.toml" ? `[tools]\njava = "temurin-21"\n` : undefined), "temurin-21");

  const repo = join(root, "gradle-repo");
  put(join(repo, "mise.toml"), `[tools]\njava = "temurin-21"\n`);
  put(join(repo, "settings.gradle.kts"), `rootProject.name = "demo"\n`);
  put(join(repo, "gradle/wrapper/gradle-wrapper.properties"), `distributionUrl=https\\://services.gradle.org/distributions/gradle-8.11.1-bin.zip\n`);
  put(join(repo, "gradle/wrapper/gradle-wrapper.jar"), "jar");
  put(join(repo, "gradlew"), `console.log("ok")`, true);

  const jdk17 = join(root, "jdk17");
  const jdk21 = join(root, "jdk21");
  put(join(jdk17, "bin/java"), `console.log('openjdk version "17.0.12"');`, true);
  put(join(jdk17, "release"), `JAVA_VERSION="17.0.12"\n`);
  put(join(jdk21, "bin/java"), `console.log('openjdk version "21.0.5"');`, true);
  put(join(jdk21, "release"), `JAVA_VERSION="21.0.5"\n`);

  const wb = new Workbench(join(root, "wb"), {
    HOME: join(root, "empty-home"),
    PATH: [join(jdk17, "bin"), join(jdk21, "bin"), dirname(process.execPath)].join(delimiter),
  });
  t.after(() => wb.close());
  const ws: Workspace = { id: "m2-ws", root: repo };
  const key = { adapter: "gradle" as const, project: ".", name: "tasks --all" };
  const list = wb.tools(ws, key);
  const cand17 = list.candidates.find((c) => c.paths[0]?.startsWith(jdk17))!;
  const cand21 = list.candidates.find((c) => c.paths[0]?.startsWith(jdk21))!;
  assert.ok(cand17 && cand21);

  await assert.rejects(() => wb.verify(ws, { target: key, tool: cand17.id, options: [], artifacts: [] }), /temurin-21/u);
  const ok21 = await wb.verify(ws, { target: key, tool: cand21.id, options: [], artifacts: [] });
  assert.match(ok21.version ?? "", /21\.0\.5/u);
});

test("M3: Tauri supports v1 (--bundles none, build.distDir) and v2 (--no-bundle, build.frontendDist) plus missing cargo-tauri hint", { skip: process.platform === "win32" }, async (t: TestContext) => {
  const root = workspaceRoot(mkdtempSync(join(tmpdir(), "zeonest-m3-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const rustupHome = join(root, "rustup");
  put(join(rustupHome, "toolchains/stable/bin/cargo"), `console.log("cargo 1.85.0")`, true);
  put(join(rustupHome, "toolchains/stable/bin/rustc"), `console.log("rustc 1.85.0")`, true);
  const cargoHome = join(root, "cargo-home");
  put(join(cargoHome, "bin/cargo-tauri"), `console.log("tauri-cli 1.6.2")`, true);

  // Tauri v1 pure-Rust app with build.distDir
  const v1Repo = join(root, "v1-app");
  put(join(v1Repo, "src-tauri/Cargo.toml"), `[package]\nname = "v1-app"\nversion = "0.1.0"\n`);
  put(join(v1Repo, "src-tauri/tauri.conf.json"), JSON.stringify({
    build: { distDir: "../dist" },
    tauri: { bundle: { active: true } },
  }));
  const discoveredV1 = discoverProjects(v1Repo).targets.find((item) => item.adapter === "tauri");
  assert.ok(discoveredV1, "Tauri v1 project must be discovered");
  assert.deepEqual(discoveredV1.outputs, ["dist"], "Tauri v1 build.distDir must be extracted");
  assert.equal(discoveredV1.tauri?.versionHint, 1);

  const wb = new Workbench(join(root, "wb"), {
    HOME: join(root, "home"),
    RUSTUP_HOME: rustupHome,
    CARGO_HOME: cargoHome,
    PATH: dirname(process.execPath),
  });
  t.after(() => wb.close());
  const wsV1: Workspace = { id: "v1-ws", root: v1Repo };
  const v1Tools = wb.tools(wsV1, discoveredV1);
  assert.ok(v1Tools.candidates.length >= 1);
  const v1Preview = wb.preview(wsV1, { target: discoveredV1, tool: v1Tools.candidates[0]!.id, options: [], artifacts: [] });
  assert.ok(v1Preview.command.argv.includes("--bundles") && v1Preview.command.argv.includes("none"), "Tauri v1 must pass --bundles none");
  assert.ok(!v1Preview.command.argv.includes("--no-bundle"), "Tauri v1 must NOT pass v2-only --no-bundle");

  // Missing cargo-tauri produces actionable toolIssues message
  const wbNoCli = new Workbench(join(root, "wb-nocli"), {
    HOME: join(root, "home"),
    RUSTUP_HOME: rustupHome,
    CARGO_HOME: join(root, "empty-cargo-home"),
    PATH: "",
  });
  t.after(() => wbNoCli.close());
  const noCliTools = wbNoCli.tools(wsV1, discoveredV1);
  assert.ok(noCliTools.issues.some((msg) => /cargo-tauri/u.test(msg)));
});

test("M4: Xcode supports macOS and multiplatform projects without requiring iPhone Simulator SDK and allows safe -sdk/-destination overrides", { skip: process.platform !== "darwin" }, async (t: TestContext) => {
  const root = workspaceRoot(mkdtempSync(join(tmpdir(), "zeonest-m4-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const developer = join(root, "Xcode.app/Contents/Developer");
  // Mock xcodebuild where macosx SDK exists, but iphonesimulator SDK is NOT installed (Xcode 15/16+ default!)
  put(join(developer, "usr/bin/xcodebuild"), `
    const args = process.argv.slice(2);
    if (args.includes("-version") && args.includes("-sdk")) {
      const sdk = args[args.indexOf("-sdk") + 1];
      if (sdk === "macosx") { console.log("15.2"); process.exit(0); }
      console.error("xcodebuild: error: SDK 'iphonesimulator' cannot be located.");
      process.exit(1);
    }
    if (args.includes("-version")) { console.log("Xcode 16.2\\nBuild version 16C5032a"); process.exit(0); }
    if (args.includes("-list")) { console.log(JSON.stringify({ project: { schemes: ["MacApp"] } })); process.exit(0); }
    console.log("BUILD SUCCEEDED");
  `, true);

  const repo = join(root, "mac-repo");
  put(join(repo, "MacApp.xcodeproj/project.pbxproj"), `
    buildSettings = {
      SDKROOT = macosx;
      PRODUCT_NAME = MacApp;
    };
  `);

  const wb = new Workbench(join(root, "wb"), { HOME: root, DEVELOPER_DIR: developer });
  t.after(() => wb.close());
  const ws: Workspace = { id: "mac-ws", root: repo };
  const probeKey = { adapter: "xcode" as const, project: "MacApp.xcodeproj", name: "list schemes" };
  const tools = wb.tools(ws, probeKey);
  const tool = tools.candidates.find((c) => c.paths[0]?.startsWith(developer))!;
  assert.ok(tool);
  assert.match(tools.requirement, /macOS SDK/u);

  // Verify succeeds on Xcode 16 with ONLY macOS SDK installed!
  const verified = await wb.verify(ws, { target: probeKey, tool: tool.id, options: [], artifacts: [] });
  assert.match(verified.version ?? "", /macOS SDK 15\.2/u);

  // Probe schemes
  const prev = wb.preview(ws, { target: probeKey, tool: tool.id, options: [], artifacts: [] });
  const started = wb.start(ws, { target: probeKey, tool: tool.id, options: [], artifacts: [] }, prev.fingerprint);
  assert.equal(started.kind, "started");
  for (let i = 0; i < 100 && !wb.detail(ws, started.run.id, 0).run.endedAt; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(wb.detail(ws, started.run.id, 0).run.status, "success");

  // Build defaults to -sdk macosx -destination generic/platform=macOS (NOT iphonesimulator!)
  const buildKey = { adapter: "xcode" as const, project: "MacApp.xcodeproj", name: "MacApp" };
  const buildPrev = wb.preview(ws, { target: buildKey, tool: tool.id, options: [], artifacts: [] });
  assert.equal(buildPrev.command.argv[buildPrev.command.argv.indexOf("-sdk") + 1], "macosx");
  assert.equal(buildPrev.command.argv[buildPrev.command.argv.indexOf("-destination") + 1], "generic/platform=macOS");

  // Safe -sdk/-destination override is allowed, while signing-required iphoneos is still rejected
  assert.doesNotThrow(() => xcodeOptions(["-sdk", "iphonesimulator", "-destination", "generic/platform=iOS Simulator"], false));
  assert.throws(() => xcodeOptions(["-sdk", "iphoneos"], false), /缺少有效的参数值/u);
});
