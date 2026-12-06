import { accessSync, constants, opendirSync, statSync } from "node:fs";
import { relative } from "node:path";
import { PROBE_TARGET_LIMIT } from "../shared/contracts";
import type { ProjectTarget } from "./projects";
import { misePin } from "./mise";
import { wrapperVersion } from "./gradle-runtime.ts";
import { inspectAndroidProject, parseGradleSettings } from "./android";
import { at, digest, projectDirs, readText, resolveWithin } from "./paths";

export type Gradle = { wrapper?: string; jar?: string; distributionVersion?: string; volatile?: boolean; androidProject?: boolean; agpVersion?: string };
export type XcodePlatform = "ios" | "macos" | "multiplatform";
export type Xcode = { kind: "workspace" | "project"; derived: string; platform: XcodePlatform; volatile?: boolean };

function scanInputs(root: string, project: string, extension: RegExp, hidden = false) {
  const files: [string, string][] = [];
  let limited = false;
  let seen = 0;
  function scan(dir: string, depth: number) {
    if (depth > 18 || seen >= 10000 || files.length >= 768) { limited = true; return; }
    const handle = opendirSync(resolveWithin(root, dir));
    try {
      for (let entry; (entry = handle.readSync()) !== null;) {
        if (++seen > 10000 || files.length >= 768) { limited = true; break; }
        if (/^(?:\.git|\.pi|\.gradle|\.zeonest-build|build|node_modules|Pods|target|dist)$/u.test(entry.name)) continue;
        const path = at(dir, entry.name);
        if (entry.isDirectory() && (hidden || !entry.name.startsWith("."))) scan(path, depth + 1);
        else if (entry.isFile() && extension.test(path)) {
          const text = readText(root, path);
          if (text !== undefined) files.push([path, digest(text)]);
        } else if (entry.isSymbolicLink() && extension.test(path)) limited = true;
      }
    } finally { handle.closeSync(); }
  }
  try { scan(project, 0); }
  catch { limited = true; }
  return { files: files.sort(([a], [b]) => a.localeCompare(b)), limited };
}

function gradleInputs(root: string, project: string, settings: string) {
  // Determine whether this Gradle build fits a strictly deterministic subset
  // (eligible for cross-workspace shared caching) while ALWAYS collecting
  // build-file stamps for workspace-scoped persistent caching & staleness detection.
  const quoted = (s: string) => `(?:"${s}"|'${s}')`;
  const literal = quoted("[\\w.-]+");
  const module = quoted(":?[\\w-]+(?::[\\w-]+)*");
  const list = `${module}(?:\\s*,\\s*${module})*`;
  const name = `rootProject\\.name\\s*=\\s*${literal}`;
  const row = new RegExp(`^(?:${name}|include\\s*\\(\\s*${list}\\s*\\)|include\\s+${list})\\s*;?$`, "u");
  const significant = (text: string) => text.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line && !line.startsWith("//"));
  let volatile = !significant(settings).every((line) => row.test(line));

  const parsedSettings = parseGradleSettings(settings);
  const dirs = new Set([project]);
  for (const mod of parsedSettings.modules) {
    const parts = mod.dir.split("/").filter(Boolean);
    for (let length = 1; length <= parts.length; length++) {
      dirs.add(at(project, parts.slice(0, length).join("/")));
    }
  }
  for (const inc of parsedSettings.includedBuilds) {
    dirs.add(at(project, inc));
  }

  const files: [string, string][] = [];
  const directory = resolveWithin(root, project);
  const exists = (path: string) => {
    try { statSync(resolveWithin(root, path)); return true; }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; }
  };
  try {
    for (const extra of ["buildSrc", "gradle/libs.versions.toml", "gradle/gradle-daemon-jvm.properties"]) {
      if (exists(at(project, extra))) volatile = true;
    }
    const catalog = readText(root, at(project, "gradle/libs.versions.toml"), 256 * 1024);
    if (catalog !== undefined) files.push(["gradle/libs.versions.toml", digest(catalog)]);

    for (const dir of [...dirs].slice(0, 128)) {
      if (!exists(dir)) { volatile = true; continue; }
      for (const fileName of ["build.gradle", "build.gradle.kts", "gradle.properties"]) {
        const path = at(dir, fileName);
        const text = readText(root, path, 256 * 1024);
        if (text === undefined) continue;
        files.push([relative(directory, resolveWithin(root, path)), digest(text)]);
        const script = significant(text).join(" ");
        const plugin = `(?:base|java|java-library|application)`;
        if (script && (fileName === "gradle.properties" || !new RegExp(`^plugins\\s*\\{\\s*(?:(?:${plugin}|id\\s*\\(\\s*["']${plugin}["']\\s*\\)|id\\s+["']${plugin}["'])\\s*;?\\s*)*\\}$`, "u").test(script))) volatile = true;
      }
    }
  } catch { volatile = true; }
  if (dirs.size > 128) volatile = true;
  if (volatile) {
    const fallback = scanInputs(root, project, /(?:\.gradle(?:\.kts)?|\.properties|\.toml)$/u);
    for (const [file, stamp] of fallback.files) files.push([relative(directory, resolveWithin(root, file)), stamp]);
  }
  return { files: [...new Map(files)].sort(([a], [b]) => a.localeCompare(b)), volatile, includedBuilds: parsedSettings.includedBuilds };
}

export function discoverGradle(root: string, dirs: string[], notices: string[], targets: ProjectTarget[]) {
  const includedBuildRoots = new Set<string>();
  for (const project of dirs) {
    if ([...includedBuildRoots].some((inc) => project === inc || project.startsWith(inc + "/"))) continue;
    try {
      const names = ["settings.gradle", "settings.gradle.kts", "build.gradle", "build.gradle.kts"];
      const inputs = names.map((name) => readText(root, at(project, name)));
      const index = inputs.findIndex((value) => value !== undefined);
      if (index < 0) continue;
      // A module build file is not a separate invocation root when it lives beneath settings.
      if (index >= 2 && targets.some((t) => (t.gradle || t.adapter === "android") && (t.project === "." || project.startsWith(t.project + "/")))) continue;
      const source = at(project, names[index]!);
      const wrapper = at(project, "gradlew");
      const jar = at(project, "gradle/wrapper/gradle-wrapper.jar");
      const properties = readText(root, at(project, "gradle/wrapper/gradle-wrapper.properties"));
      let gradle: Gradle = {};
      if (readText(root, wrapper) !== undefined || properties !== undefined) {
        accessSync(resolveWithin(root, wrapper), constants.X_OK);
        if (!properties || !statSync(resolveWithin(root, jar)).isFile()) throw new Error("Gradle Wrapper 缺少配置或 JAR");
        gradle = { wrapper, jar, distributionVersion: wrapperVersion(properties) };
      }
      const settingsText = inputs[0] ?? inputs[1] ?? "";
      const input = gradleInputs(root, project, settingsText);
      includedBuildRoots.add(at(project, "buildSrc"));
      for (const inc of input.includedBuilds) {
        includedBuildRoots.add(at(project, inc));
      }
      const competingScripts = (inputs[0] !== undefined && inputs[1] !== undefined) || (inputs[2] !== undefined && inputs[3] !== undefined);
      gradle.volatile = input.volatile || competingScripts || index >= 2;
      const miseJava = misePin(project, "java", (path) => readText(root, path));
      const stamp = digest(JSON.stringify([inputs, properties, input.files, miseJava]));

      // Inspect for Android modules — if found, expose a first-class Android target
      const androidInfo = inspectAndroidProject(root, project, settingsText);
      if (androidInfo.modules.length > 0) {
        gradle.androidProject = true;
        gradle.agpVersion = androidInfo.agpVersion;
        targets.push({
          adapter: "android",
          project,
          source,
          cwd: project,
          requirements: { miseJava },
          stamp,
          gradle,
          name: "Android",
          confirmed: true,
          outputs: [],
          supportsClean: true,
          supportsSync: true,
          android: {
            modules: androidInfo.modules,
            defaultModule: androidInfo.defaultModule,
            compileSdk: androidInfo.compileSdk,
            agpVersion: androidInfo.agpVersion,
          },
        });
      }

      targets.push({
        adapter: "gradle",
        project,
        source,
        cwd: project,
        requirements: { miseJava },
        stamp,
        gradle,
        name: "tasks --all",
        operation: "probe",
        outputs: [],
        supportsClean: true,
        supportsSync: true,
      });
    } catch (error) { notices.push(`${project}：${(error as Error).message}`); }
  }
}

function detectXcodePlatform(pbxContents: readonly string[]): XcodePlatform {
  let hasMac = false;
  let hasIos = false;
  for (const text of pbxContents) {
    if (/\bSDKROOT\s*=\s*"?macosx"?\s*;/u.test(text) || /\bSUPPORTED_PLATFORMS\s*=\s*[^;]*\bmacosx\b/u.test(text)) hasMac = true;
    if (/\bSDKROOT\s*=\s*"?iphone(?:os|simulator)"?\s*;/u.test(text) || /\bSUPPORTED_PLATFORMS\s*=\s*[^;]*\biphone(?:os|simulator)\b/u.test(text)) hasIos = true;
  }
  if (hasMac && hasIos) return "multiplatform";
  if (hasMac) return "macos";
  return "ios";
}

function readPbxprojSummary(root: string, rel: string): { stamp: string; text?: string; oversized?: boolean } | undefined {
  try {
    const abs = resolveWithin(root, rel);
    const st = statSync(abs, { bigint: true });
    if (!st.isFile()) return undefined;
    if (st.size <= 16n * 1024n * 1024n) {
      const text = readText(root, rel, 16 * 1024 * 1024);
      if (text !== undefined) return { stamp: digest(text), text };
    }
    return { stamp: [st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":"), oversized: true };
  } catch {
    return undefined;
  }
}

export function discoverXcode(root: string, notices: string[], targets: ProjectTarget[]) {
  for (const project of projectDirs(root).dirs.filter((s) => /\.(?:xcworkspace|xcodeproj)$/u.test(s) && !s.includes(".xcodeproj/"))) {
    const kind = project.endsWith(".xcworkspace") ? "workspace" : "project";
    const source = at(project, kind === "workspace" ? "contents.xcworkspacedata" : "project.pbxproj");
    const parent = project.split("/").slice(0, -1).join("/") || ".";
    try {
      const rootSummary = kind === "project" ? readPbxprojSummary(root, source) : undefined;
      const contents = kind === "workspace" ? readText(root, source, 2 * 1024 * 1024) : rootSummary?.stamp;
      if (!contents) continue;
      const referenced = kind === "workspace" ? [...contents.matchAll(/location\s*=\s*"(?:group|container):([^"<>]+\.xcodeproj)"/gu)].slice(0, 48).flatMap(([, path]) => {
        const summary = readPbxprojSummary(root, at(parent, `${path}/project.pbxproj`));
        return summary ? [{ path: path!, summary }] : [];
      }) : [];
      const pbxTexts = [
        ...(rootSummary?.text ? [rootSummary.text] : []),
        ...referenced.flatMap(({ summary }) => (summary.text ? [summary.text] : [])),
      ];
      const platform = detectXcodePlatform(pbxTexts);
      const schemeDirs = [project, ...referenced.map(({ path }) => at(parent, path))];
      const scans = schemeDirs.map((dir) => scanInputs(root, dir, /(?:\.xcscheme|Package\.resolved|\.xcconfig)$/u, true));
      const volatile = scans.some(({ limited }) => limited)
        || !!rootSummary?.oversized
        || referenced.some(({ summary }) => !!summary.oversized)
        || (kind === "workspace" && (contents.match(/\.xcodeproj["']/gu)?.length ?? 0) !== referenced.length);
      const declarations = scans.flatMap((scan) => scan.files);
      const derived = `.zeonest-build/xcode/${digest(project).slice(0, 20)}`;
      targets.push({
        adapter: "xcode",
        project,
        source,
        cwd: parent,
        requirements: {},
        stamp: digest(JSON.stringify([contents, referenced.map(({ path, summary }) => [path, summary.stamp]), declarations])),
        xcode: { kind, derived, platform, volatile },
        name: "list schemes",
        operation: "probe",
        outputs: [],
        supportsClean: true,
        supportsSync: true,
      });
    } catch (error) { notices.push(`${source}：${(error as Error).message}`); }
  }
}

const gradleTask = (name: string) => {
  const task = name.split(":").at(-1) ?? "";
  if (!/^:?(?:[\w-][\w.-]*:)*[\w-][\w.-]*$/u.test(name) || task.startsWith("-") || name.length > 192 || name.split(":").some((part) => part === "." || part === "..")) return false;
  if (task === "clean") return true;
  const words = task.replace(/([A-Z])([A-Z][a-z])/gu, "$1 $2").replace(/([a-z0-9])([A-Z])/gu, "$1 $2").toLowerCase().split(/[ ._-]+/u);
  // Release can be a variant of a local build or unit test; it isn't a publishing verb.
  return !words.some((word) => /^(?:push\w*|publish\w*|deploy\w*|upload\w*|sign|signing|connected\w*|devices?|install\w*|uninstall\w*|archive|run|release)$/u.test(word) && !(word === "release" && words[0] !== "release")) && !/^(?:init|wrapper)$/iu.test(task);
};
const schemeName = (name: string) => name.length <= 128 && !!name.trim() && !/^\s*-/u.test(name) && !/[\u0000-\u001f\u007f]/u.test(name);

export function gradleTaskPriority(name: string) {
  const pieces = name.split(":");
  const qualified = pieces.length > 2;
  const task = pieces.at(-1) ?? "";
  const variantOutput = /^(?:assemble|bundle)[A-Z0-9]/u.test(task) &&
    !/(?:Classes|Resources|Metadata|Test|ToDir|Lint|Aar|Jar)/u.test(task);
  const distribution = /^(?:create.*Distributable|distZip|distTar)$/u.test(task);
  if (qualified && (variantOutput || distribution)) return 4;
  if (/^(?:build|assemble|bundle|package)(?:$|[A-Z0-9_.-])|^(?:jar|war|distZip|distTar)$|(?:Jar|War|Distributable)$/u.test(task)) return qualified ? 3 : 2;
  if (task === "clean") return qualified ? 2 : 1;
  return qualified ? 1 : 0;
}

export type ProbeTargets = { names: string[]; limited: boolean };
const GRADLE_LINE_LIMIT = 16 * 1024;

export function gradleProbe(filter?: string) {
  let line = "";
  let skippingLine = false;
  let limited = false;
  let sawListing = false;
  let group: string | undefined;
  let inTasks = false;
  const retained = new Map<string, number>();

  function acceptLine(text: string) {
    if (group && /^-{3,}\s*$/u.test(text)) {
      inTasks = true;
      sawListing = true;
      group = undefined;
      return;
    }
    group = text.includes(" - ") ? undefined : /^([^\s].*?) tasks\s*$/iu.exec(text)?.[1];
    if (group || /^(?:Rules\s*$|To see |BUILD (?:SUCCESSFUL|FAILED)\b)/u.test(text)) inTasks = false;
    if (!inTasks) return;
    const name = /^(:?[\w.:-]+)(?:\s+-\s+.*)?\s*$/u.exec(text)?.[1];
    if (!name || !gradleTask(name)) return;
    const path = name.startsWith(":") ? name : ":" + name;
    if (filter && !path.toLowerCase().includes(filter.toLowerCase())) return;
    if (retained.has(path)) return;
    const priority = gradleTaskPriority(path);
    if (retained.size === PROBE_TARGET_LIMIT) {
      limited = true;
      let victim: string | undefined;
      let lowest = priority;
      for (const [key, item] of retained) {
        if (item < priority && item <= lowest) { lowest = item; victim = key; }
      }
      if (victim === undefined) return;
      retained.delete(victim);
    }
    retained.set(path, priority);
  }

  return {
    push(chunk: string) {
      let from = 0;
      while (from < chunk.length) {
        const newline = chunk.indexOf("\n", from);
        const end = newline < 0 ? chunk.length : newline;
        if (!skippingLine) {
          if (line.length + end - from <= GRADLE_LINE_LIMIT) line += chunk.slice(from, end);
          else { line = ""; skippingLine = true; limited ||= inTasks; group = undefined; }
        }
        if (newline < 0) break;
        if (!skippingLine) acceptLine(line.endsWith("\r") ? line.slice(0, -1) : line);
        line = "";
        skippingLine = false;
        from = newline + 1;
      }
    },
    finish(): ProbeTargets {
      if (!skippingLine && line) acceptLine(line);
      if (!sawListing) throw new Error("Gradle 没有返回可识别的任务列表");
      return { names: [...retained.keys()], limited };
    },
  };
}

export function parseXcodeProbe(output: string): ProbeTargets {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("xcodebuild 没有返回 scheme JSON");
  try {
    const parsed = JSON.parse(output.slice(start, end + 1)) as { workspace?: { schemes?: unknown }; project?: { schemes?: unknown } };
    const schemes = (parsed.workspace ?? parsed.project)?.schemes ?? [];
    if (!(parsed.workspace || parsed.project) || !Array.isArray(schemes)) throw new Error("scheme 列表缺失");
    const names = [...new Set(schemes.filter((s): s is string => typeof s === "string" && schemeName(s)))];
    return { names: names.slice(0, PROBE_TARGET_LIMIT), limited: names.length > PROBE_TARGET_LIMIT };
  } catch (error) { throw new Error("无法读取 xcodebuild scheme 列表", { cause: error }); }
}

export function nativeTarget(probe: ProjectTarget, name: string): ProjectTarget | undefined {
  if (!probe.operation) return;
  if (probe.xcode && schemeName(name)) return { ...probe, name, operation: undefined, confirmed: true, outputs: [], supportsClean: true };
  if (!probe.gradle || !gradleTask(name)) return;
  return { ...probe, name, operation: undefined, confirmed: true, outputs: [], supportsClean: true };
}
