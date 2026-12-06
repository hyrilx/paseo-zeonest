import { lstatSync, opendirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { AndroidModule } from "../shared/contracts";
import { at, readText, resolveWithin } from "./paths";

export type ParsedGradleSettings = {
  modules: { path: string; dir: string }[];
  includedBuilds: string[];
};

export type AndroidBuildArtifactInfo = {
  sourcePath: string;
  name: string;
  kind: "apk" | "aab" | "aar";
  variant: string;
  applicationId?: string;
  versionName?: string;
  versionCode?: number;
  sizeBytes: number;
  mtimeMs: number;
};

function stripComments(source: string): string {
  let out = "";
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === "\n") { inLineComment = false; out += "\n"; }
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") { inBlockComment = false; i++; }
      else if (ch === "\n") out += "\n";
      continue;
    }
    if (inSingle) {
      out += ch;
      if (ch === "\\" && next !== undefined) { out += next; i++; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === "\\" && next !== undefined) { out += next; i++; continue; }
      if (ch === "\"") inDouble = false;
      continue;
    }
    if (ch === "/" && next === "/") { inLineComment = true; i++; continue; }
    if (ch === "/" && next === "*") { inBlockComment = true; i++; continue; }
    if (ch === "'") inSingle = true;
    else if (ch === "\"") inDouble = true;
    out += ch;
  }
  return out;
}

const VALID_MODULE_PATH = /^:?[\w-]+(?::[\w-]+)*$/u;

export function normalizeModulePath(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!VALID_MODULE_PATH.test(trimmed)) return undefined;
  return trimmed.startsWith(":") ? trimmed : ":" + trimmed;
}

export function parseGradleSettings(text: string): ParsedGradleSettings {
  const cleaned = stripComments(text);
  const moduleOrder: string[] = [];
  const moduleSet = new Set<string>();
  const customDirs = new Map<string, string>();
  const includedBuilds = new Set<string>();

  const addModule = (raw: string) => {
    const normalized = normalizeModulePath(raw);
    if (!normalized || moduleSet.has(normalized)) return;
    moduleSet.add(normalized);
    moduleOrder.push(normalized);
  };

  // Match include(...) across multiple lines (Kotlin DSL and parenthesized Groovy)
  for (const match of cleaned.matchAll(/\binclude\s*\(([^)]*)\)/gu)) {
    const body = match[1] ?? "";
    for (const q of body.matchAll(/["']([^"']+)["']/gu)) {
      if (q[1]) addModule(q[1]);
    }
  }
  // Match Groovy unparenthesized include ':app', ':lib' (including multi-line comma continuations)
  for (const match of cleaned.matchAll(/^\s*include\s+((?:["'][^"']+["'])(?:\s*,\s*["'][^"']+["'])*)/gmu)) {
    const body = match[1] ?? "";
    for (const q of body.matchAll(/["']([^"']+)["']/gu)) {
      if (q[1]) addModule(q[1]);
    }
  }
  // Match includeBuild("plugins") or includeBuild 'plugins'
  for (const match of cleaned.matchAll(/\bincludeBuild\s*(?:\(\s*)?["']([^"']+)["']/gu)) {
    const raw = match[1]?.trim().replace(/^\.\//u, "").replace(/\/+$/u, "");
    if (raw && !raw.startsWith("..") && !raw.startsWith("/")) includedBuilds.add(raw);
  }
  // Match project(":foo").projectDir = file("bar/baz") or File(rootDir, "bar/baz")
  for (const match of cleaned.matchAll(/project\s*\(\s*["']([^"']+)["']\s*\)\s*\.projectDir\s*=\s*(?:file|File)\s*\(\s*(?:rootDir\s*,\s*)?["']([^"']+)["']\s*\)/gu)) {
    const mod = normalizeModulePath(match[1] ?? "");
    const dir = match[2]?.trim().replace(/^\.\//u, "").replace(/\/+$/u, "");
    if (mod && dir && !dir.startsWith("..") && !dir.startsWith("/")) customDirs.set(mod, dir);
  }

  const modules = moduleOrder.map((path) => ({
    path,
    dir: customDirs.get(path) ?? path.replace(/^:/u, "").replaceAll(":", "/"),
  }));
  return { modules, includedBuilds: [...includedBuilds] };
}

function extractBraceBlock(source: string, headerPattern: RegExp): string | undefined {
  const match = headerPattern.exec(source);
  if (!match) return undefined;
  const openIndex = source.indexOf("{", match.index + match[0].length - 1);
  if (openIndex < 0) return undefined;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i]!;
    if (inSingle) {
      if (ch === "\\") { i++; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") { i++; continue; }
      if (ch === "\"") inDouble = false;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === "\"") inDouble = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return source.slice(openIndex + 1, i);
    }
  }
  return undefined;
}

const RESERVED_BUILD_TYPE_WORDS = new Set([
  "debug", "release", "getByName", "create", "named", "maybeCreate", "register", "all", "configureEach",
  "initWith", "matchingFallbacks", "proguardFiles", "signingConfig", "buildConfigField", "resValue",
  "manifestPlaceholders", "val", "var", "if", "else", "for", "while", "apply", "with", "let", "also", "run",
]);

function extractNamedBlocks(block: string): string[] {
  const names = new Set<string>();
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (const line of block.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (depth === 0 && !inSingle && !inDouble) {
      // Only match top-level container calls (exclude receiver-qualified calls like signingConfigs.getByName("..."))
      for (const match of trimmed.matchAll(/(?:^|[;\s{(])(?:create|getByName|named|maybeCreate|register)\s*\(\s*["']([a-zA-Z][\w-]*)["']\s*\)/gu)) {
        if (match[1]) names.add(match[1]);
      }
      const m = /^([a-zA-Z][\w-]*)\s*\{/u.exec(trimmed);
      if (m?.[1] && !RESERVED_BUILD_TYPE_WORDS.has(m[1])) names.add(m[1]);
    }
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i]!;
      if (inSingle) {
        if (ch === "\\") { i++; continue; }
        if (ch === "'") inSingle = false;
        continue;
      }
      if (inDouble) {
        if (ch === "\\") { i++; continue; }
        if (ch === "\"") inDouble = false;
        continue;
      }
      if (ch === "'") inSingle = true;
      else if (ch === "\"") inDouble = true;
      else if (ch === "{") depth++;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
  }
  return [...names];
}

export function capitalizeVariantPart(part: string): string {
  return part ? part[0]!.toUpperCase() + part.slice(1) : "";
}

function combineFlavors(groups: string[][]): string[] {
  if (!groups.length) return [""];
  return groups.reduce<string[]>((acc, list) => {
    const next: string[] = [];
    for (const prefix of acc) {
      for (const item of list) {
        next.push(prefix ? prefix + capitalizeVariantPart(item) : item);
      }
    }
    return next;
  }, [""]);
}

function parseVariants(androidBlock: string): string[] {
  const buildTypesSet = new Set<string>(["debug", "release"]);
  const btBlock = extractBraceBlock(androidBlock, /\bbuildTypes\s*\{/u);
  if (btBlock) {
    for (const name of extractNamedBlocks(btBlock)) buildTypesSet.add(name);
  }
  const buildTypes = [...buildTypesSet];

  // Flavor dimensions
  const dimensions: string[] = [];
  for (const m of androidBlock.matchAll(/\bflavorDimensions\s*(?:\+=\s*|\(\s*|\s+)([^\n]+)/gu)) {
    for (const q of (m[1] ?? "").matchAll(/["']([a-zA-Z][\w-]*)["']/gu)) {
      if (q[1] && !dimensions.includes(q[1])) dimensions.push(q[1]);
    }
  }

  const pfBlock = extractBraceBlock(androidBlock, /\bproductFlavors\s*\{/u);
  if (!pfBlock) return buildTypes;
  const flavorNames = extractNamedBlocks(pfBlock);
  if (!flavorNames.length) return buildTypes;

  const byDimension = new Map<string, string[]>();
  const defaultDim = dimensions[0] ?? "default";
  for (const name of flavorNames) {
    const sub = extractBraceBlock(pfBlock, new RegExp(`(?:create|getByName|named|maybeCreate|register)\\s*\\(\\s*["']${name}["']\\s*\\)\\s*\\{|\\b${name}\\s*\\{`, "u"));
    const dim = sub ? /\bdimension\s*(?:=|\s)\s*["']([a-zA-Z][\w-]*)["']/u.exec(sub)?.[1] ?? defaultDim : defaultDim;
    const list = byDimension.get(dim) ?? [];
    list.push(name);
    byDimension.set(dim, list);
  }

  const orderedDims = dimensions.length ? dimensions.filter((d) => byDimension.has(d)) : [...byDimension.keys()];
  for (const d of byDimension.keys()) {
    if (!orderedDims.includes(d)) orderedDims.push(d);
  }
  const groups = orderedDims.map((d) => byDimension.get(d)!).filter((g) => g.length > 0);
  const flavorCombos = combineFlavors(groups);

  const variants: string[] = [];
  for (const flavor of flavorCombos) {
    for (const bt of buildTypes) {
      const variant = flavor ? flavor + capitalizeVariantPart(bt) : bt;
      if (!variants.includes(variant)) variants.push(variant);
    }
  }
  return variants.slice(0, 64);
}

export function parseLauncherActivity(manifestXml: string): string | undefined {
  const cleaned = manifestXml.replace(/<!--[\s\S]*?-->/gu, "");
  // Match only non-self-closing <activity ...>...</activity> and <activity-alias ...>...</activity-alias>
  const blocks = cleaned.matchAll(/<(activity(?:-alias)?)\b([^>]*?)(?<!\/)>([\s\S]*?)<\/\1>/gu);
  for (const match of blocks) {
    const attrs = match[2] ?? "";
    const body = match[3] ?? "";
    if (!/android\.intent\.action\.MAIN/u.test(body) || !/android\.intent\.category\.LAUNCHER/u.test(body)) continue;
    // Both <activity> and <activity-alias> launch via their own android:name component
    const found = /\bandroid:name\s*=\s*["']([^"']+)["']/u.exec(attrs)?.[1];
    if (found && /^[\w.$]+$/u.test(found)) return found;
  }
  return undefined;
}

function parseManifestPackage(manifestXml: string): string | undefined {
  const cleaned = manifestXml.replace(/<!--[\s\S]*?-->/gu, "");
  const header = /<manifest\b([^>]*)>/u.exec(cleaned)?.[1];
  const pkg = header && /\bpackage\s*=\s*["']([a-zA-Z][\w.]*)["']/u.exec(header)?.[1];
  return pkg || undefined;
}

type DetectedAndroidPlugin = { kind: AndroidModule["kind"]; kmpLibrary?: boolean };

function stripApplyFalseLines(script: string): string {
  return script
    .split(/\r?\n/u)
    .filter((line) => !/\bapply\s*(?:\(\s*false\s*\)|false)\b/u.test(line))
    .join("\n");
}

function directAndroidPluginKind(text: string): DetectedAndroidPlugin | undefined {
  const active = stripApplyFalseLines(text);
  if (/["']com\.android\.application["']/u.test(active)) return { kind: "application" };
  if (/["']com\.android\.dynamic-feature["']/u.test(active)) return { kind: "dynamic-feature" };
  if (/["']com\.android\.kotlin\.multiplatform\.library["']/u.test(active)) return { kind: "library", kmpLibrary: true };
  if (/["']com\.android\.library["']/u.test(active)) return { kind: "library" };
  return undefined;
}

const GRADLE_ROOT_SCRIPTS = new Set([
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "init.gradle",
  "init.gradle.kts",
]);

function readCatalogPluginIdMap(root: string, project: string): Map<string, string> {
  const map = new Map<string, string>();
  const toml = readText(root, at(project, "gradle/libs.versions.toml"), 256 * 1024);
  if (!toml) return map;
  let inPlugins = false;
  for (const rawLine of toml.split(/\r?\n/u)) {
    const line = rawLine.replace(/#.*$/u, "").trim();
    if (!line) continue;
    const section = /^\[([^\]]+)\]$/u.exec(line);
    if (section) {
      inPlugins = section[1]?.trim() === "plugins";
      continue;
    }
    if (!inPlugins) continue;
    const entry = /^([\w.-]+)\s*=\s*(.+)$/u.exec(line);
    if (!entry?.[1] || !entry[2]) continue;
    const accessor = entry[1].replace(/[-_]+/gu, ".");
    const rhs = entry[2].trim();
    const pluginId = /\bid\s*=\s*["']([^"']+)["']/u.exec(rhs)?.[1]
      ?? /^["']([^:"']+)["']|^["']([^:"']+):/u.exec(rhs)?.slice(1).find(Boolean);
    if (pluginId) map.set(accessor, pluginId);
  }
  return map;
}

function readConventionAndroidKinds(
  root: string,
  project: string,
  includedBuilds: string[],
  catalogIdMap: Map<string, string>,
): Map<string, DetectedAndroidPlugin> {
  const result = new Map<string, DetectedAndroidPlugin>();
  const scanRoots = [...new Set(["buildSrc", ...includedBuilds])].map((dir) => at(project, dir));
  const classKinds = new Map<string, DetectedAndroidPlugin>();
  const buildFiles: string[] = [];

  const visit = (rel: string, depth: number) => {
    if (depth > 8) return;
    let dir;
    try { dir = opendirSync(resolveWithin(root, rel)); }
    catch { return; }
    try {
      for (let item; (item = dir.readSync()) !== null;) {
        if (item.name === "build" || item.name.startsWith(".")) continue;
        const child = at(rel, item.name);
        if (item.isDirectory()) {
          visit(child, depth + 1);
        } else if (item.isFile() && /\.gradle(?:\.kts)?$/u.test(item.name)) {
          if (GRADLE_ROOT_SCRIPTS.has(item.name)) {
            if (item.name === "build.gradle" || item.name === "build.gradle.kts") buildFiles.push(child);
            continue;
          }
          const raw = readText(root, child, 64 * 1024);
          if (!raw) continue;
          const cleaned = stripComments(raw);
          const pluginId = item.name.replace(/\.gradle(?:\.kts)?$/u, "");
          if (!pluginId || !/^[\w.-]+$/u.test(pluginId)) continue;
          const detected = directAndroidPluginKind(cleaned);
          if (detected) {
            result.set(pluginId, detected);
            const pkg = /^\s*package\s+([\w.]+)/mu.exec(cleaned)?.[1];
            if (pkg) result.set(`${pkg}.${pluginId}`, detected);
          }
        } else if (item.isFile() && /\.(?:kt|java)$/u.test(item.name)) {
          const raw = readText(root, child, 64 * 1024);
          if (!raw) continue;
          const cleaned = stripComments(raw);
          const detected = directAndroidPluginKind(cleaned);
          if (!detected) continue;
          const pkg = /^\s*package\s+([\w.]+)/mu.exec(cleaned)?.[1];
          const className = /\bclass\s+([A-Z][\w]*)\b/u.exec(cleaned)?.[1] ?? item.name.replace(/\.(?:kt|java)$/u, "");
          if (className) {
            classKinds.set(className, detected);
            if (pkg) classKinds.set(`${pkg}.${className}`, detected);
          }
        }
      }
    } finally { dir.closeSync(); }
  };
  for (const dir of scanRoots) visit(dir, 0);

  // Resolve class-based convention plugins registered in gradlePlugin { plugins { register(...) { id = ...; implementationClass = ... } } }
  if (classKinds.size > 0) {
    for (const file of buildFiles) {
      const raw = readText(root, file, 128 * 1024);
      if (!raw) continue;
      const cleaned = stripComments(raw);
      for (const reg of cleaned.matchAll(/\b(?:register|create)\s*\(\s*["'][^"']+["']\s*\)\s*\{([^{}]*)\}/gu)) {
        const body = reg[1] ?? "";
        const literalId = /\bid\s*=\s*["']([\w.-]+)["']/u.exec(body)?.[1];
        const catalogAccessor = /\bid\s*=\s*libs\.plugins\.([\w.]+)\.get\(\)\.pluginId\b/u.exec(body)?.[1];
        const id = literalId ?? (catalogAccessor ? catalogIdMap.get(catalogAccessor) : undefined);
        const impl = /\bimplementationClass\s*=\s*["']([\w.$]+)["']/u.exec(body)?.[1];
        if (!id || !impl) continue;
        const simple = impl.split(".").at(-1) ?? impl;
        const detected = classKinds.get(impl) ?? classKinds.get(simple);
        if (detected) result.set(id, detected);
      }
    }
  }
  return result;
}

function readVersionCatalogPlugins(
  catalogIdMap: Map<string, string>,
  conventions: Map<string, DetectedAndroidPlugin>,
): Map<string, DetectedAndroidPlugin> {
  const result = new Map<string, DetectedAndroidPlugin>();
  for (const [accessor, pluginId] of catalogIdMap) {
    const detected = directAndroidPluginKind(`"${pluginId}"`) ?? conventions.get(pluginId);
    if (detected) result.set(accessor, detected);
  }
  return result;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function detectAndroidKind(
  script: string,
  conventions: Map<string, DetectedAndroidPlugin>,
  catalogPlugins: Map<string, DetectedAndroidPlugin>,
): DetectedAndroidPlugin | undefined {
  const active = stripApplyFalseLines(script);
  const direct = directAndroidPluginKind(active);
  if (direct) return direct;
  if (/\blibs\.plugins\.android\.application\b/u.test(active)) return { kind: "application" };
  if (/\blibs\.plugins\.android\.dynamic\.feature\b/u.test(active)) return { kind: "dynamic-feature" };
  if (/\blibs\.plugins\.android\.kotlin\.multiplatform\.library\b/u.test(active)) return { kind: "library", kmpLibrary: true };
  if (/\blibs\.plugins\.android\.library\b/u.test(active)) return { kind: "library" };
  for (const [accessor, detected] of catalogPlugins) {
    if (new RegExp(`\\blibs\\.plugins\\.${escapeRegExp(accessor)}(?![\\w.])`, "u").test(active)) return detected;
  }
  for (const [id, detected] of conventions) {
    const quoted = new RegExp(`["']${escapeRegExp(id)}["']`, "u");
    const backtick = new RegExp(`\`${escapeRegExp(id)}\``, "u");
    if (quoted.test(active) || backtick.test(active)) return detected;
  }
  if (extractBraceBlock(active, /\bandroidLibrary\s*\{/u)) {
    return { kind: "library", kmpLibrary: true };
  }
  const androidBlock = extractBraceBlock(active, /\bandroid\s*\{/u);
  if (androidBlock) {
    if (/\bapplicationId\b/u.test(androidBlock)) return { kind: "application" };
    if (/\b(?:compileSdk|namespace|minSdk|defaultConfig)\b/u.test(androidBlock)) return { kind: "library" };
  }
  return undefined;
}

function readVersionCatalogMetadata(root: string, project: string): { compileSdk?: string; agpVersion?: string } {
  const toml = readText(root, at(project, "gradle/libs.versions.toml"), 256 * 1024);
  if (!toml) return {};
  const compileSdk = /(?:android[_.-]?sdk[_.-]?compile|compile[_.-]?sdk)\s*=\s*["']?(\d{2,3})["']?/iu.exec(toml)?.[1];
  const agpVersion = /(?:agp|android[_.-]?gradle[_.-]?plugin)\s*=\s*["']([^"'\n]+)["']/iu.exec(toml)?.[1];
  return { compileSdk, agpVersion };
}

export function inspectAndroidProject(root: string, project: string, settingsText: string) {
  const parsed = parseGradleSettings(settingsText);
  const catalogIdMap = readCatalogPluginIdMap(root, project);
  const conventions = readConventionAndroidKinds(root, project, parsed.includedBuilds, catalogIdMap);
  const catalogPlugins = readVersionCatalogPlugins(catalogIdMap, conventions);
  const modules: AndroidModule[] = [];
  let compileSdk: string | undefined;

  const candidates = parsed.modules.length
    ? parsed.modules
    : [{ path: ":", dir: "." }];

  for (const mod of candidates.slice(0, 128)) {
    const dir = mod.dir === "." ? project : at(project, mod.dir);
    const buildText = readText(root, at(dir, "build.gradle.kts"), 256 * 1024)
      ?? readText(root, at(dir, "build.gradle"), 256 * 1024);
    if (!buildText) continue;
    const cleaned = stripComments(buildText);
    const detected = detectAndroidKind(cleaned, conventions, catalogPlugins);
    if (!detected) continue;
    const { kind, kmpLibrary } = detected;

    const androidBlock = extractBraceBlock(cleaned, /\bandroid(?:Library)?\s*\{/u) ?? cleaned;
    const applicationId = /\bapplicationId\s*(?:=|\s)\s*["']([a-zA-Z][\w.]*)["']/u.exec(androidBlock)?.[1];
    const namespace = /\bnamespace\s*(?:=|\s)\s*["']([a-zA-Z][\w.]*)["']/u.exec(androidBlock)?.[1];
    const localSdk = /\bcompileSdk(?:Version)?\s*(?:=|\s|\()\s*(\d{2,3})/u.exec(androidBlock)?.[1];
    if (localSdk && !compileSdk) compileSdk = localSdk;

    const variants = kmpLibrary ? ["androidMain"] : parseVariants(androidBlock);
    const defaultVariant = kmpLibrary
      ? "androidMain"
      : variants.find((v) => v.toLowerCase() === "debug")
        ?? variants.find((v) => v.toLowerCase().endsWith("debug"))
        ?? variants[0]
        ?? "debug";

    let launcherActivity: string | undefined;
    let manifestPackage: string | undefined;
    if (kind === "application") {
      const manifest = readText(root, at(dir, "src/main/AndroidManifest.xml"), 256 * 1024)
        ?? readText(root, at(dir, "src/androidMain/AndroidManifest.xml"), 256 * 1024);
      if (manifest) {
        manifestPackage = parseManifestPackage(manifest);
        const rawActivity = parseLauncherActivity(manifest);
        if (rawActivity) {
          const basePkg = namespace ?? manifestPackage ?? applicationId;
          if (rawActivity.startsWith(".") && basePkg) launcherActivity = `${basePkg}${rawActivity}`;
          else if (!rawActivity.includes(".") && basePkg) launcherActivity = `${basePkg}.${rawActivity}`;
          else launcherActivity = rawActivity;
        }
      }
    }

    modules.push({
      path: mod.path === ":" ? ":" : mod.path,
      dir,
      kind,
      ...(kmpLibrary ? { kmpLibrary: true } : {}),
      applicationId: applicationId ?? (kind === "application" ? (namespace ?? manifestPackage) : undefined),
      namespace: namespace ?? manifestPackage,
      launcherActivity,
      variants,
      defaultVariant,
    });
  }

  // Sort application modules first, then dynamic-feature, then libraries
  const rank = { application: 0, "dynamic-feature": 1, library: 2 } as const;
  modules.sort((a, b) => rank[a.kind] - rank[b.kind] || a.path.localeCompare(b.path));
  const catalog = readVersionCatalogMetadata(root, project);
  const defaultModule = modules.find((m) => m.kind === "application")?.path ?? modules[0]?.path;

  return {
    modules,
    defaultModule,
    includedBuilds: parsed.includedBuilds,
    compileSdk: compileSdk ?? catalog.compileSdk,
    agpVersion: catalog.agpVersion,
  };
}

export function extractVariantsFromGradleTasks(tasks: readonly string[]): Map<string, string[]> {
  const byModule = new Map<string, Set<string>>();
  for (const task of tasks) {
    const match = /^(:(?:[\w-]+:)*[\w-]+)?:(?:assemble|bundle)([A-Z][\w-]*)$/u.exec(task);
    if (!match) continue;
    const mod = match[1] || ":";
    const suffix = match[2]!;
    // Skip non-variant test/aggregate/intermediate tasks
    if (/^(?:AndroidTest|UnitTest|Test)$/u.test(suffix) || /(?:AndroidTest|UnitTest|Classes|Resources|Metadata|Lint|Aar|Jar)$/u.test(suffix)) continue;
    const variant = suffix[0]!.toLowerCase() + suffix.slice(1);
    const set = byModule.get(mod) ?? new Set<string>();
    set.add(variant);
    byModule.set(mod, set);
  }
  return new Map([...byModule].map(([mod, set]) => [mod, [...set].sort()]));
}

export function mergeSyncedVariants(modules: AndroidModule[], syncedTasks: readonly string[], limited = false): AndroidModule[] {
  if (!syncedTasks.length) return modules;
  const discovered = extractVariantsFromGradleTasks(syncedTasks);
  return modules.map((mod) => {
    const fromGradle = discovered.get(mod.path);
    if (!fromGradle?.length) return mod;
    // When Sync is complete (not truncated), trust Gradle's real variants over static guesses.
    const variants = (limited ? [...new Set([...fromGradle, ...mod.variants])] : fromGradle).slice(0, 64);
    const preferredFromGradle = fromGradle.find((v) => v.toLowerCase() === "debug")
      ?? fromGradle.find((v) => v.toLowerCase().endsWith("debug"))
      ?? fromGradle[0]!;
    const defaultVariant = fromGradle.includes(mod.defaultVariant) ? mod.defaultVariant : preferredFromGradle;
    return { ...mod, variants, defaultVariant };
  });
}

export function androidGradleTask(modulePath: string, variant: string, action: "build" | "run" | "clean" | "sync", format: "apk" | "aab" = "apk"): string[] {
  if (action === "sync") return ["tasks", "--all"];
  const prefix = modulePath === ":" ? "" : modulePath;
  if (action === "clean") return [prefix ? `${prefix}:clean` : "clean"];
  const cap = capitalizeVariantPart(variant);
  const verb = action === "run" || format === "apk" ? "assemble" : "bundle";
  return [`${prefix}:${verb}${cap}`];
}

function variantMatchesPath(childPath: string, variant: string): boolean {
  const pathLower = childPath.toLowerCase();
  const variantLower = variant.toLowerCase();
  if (pathLower.includes(`/${variantLower}/`) || pathLower.includes(`-${variantLower}`) || pathLower.includes(`_${variantLower}`)) {
    return true;
  }
  // Match camelCase flavor+buildType segments (e.g. stagingDebug -> /staging/debug/ or -staging-debug)
  const parts = variant.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").toLowerCase().split(/\s+/u).filter(Boolean);
  if (parts.length > 1) {
    const slash = `/${parts.join("/")}/`;
    const dash = `-${parts.join("-")}`;
    const under = `_${parts.join("_")}`;
    if (pathLower.includes(slash) || pathLower.includes(dash) || pathLower.includes(under)) return true;
  }
  return false;
}

export function discoverAndroidBuildOutputs(
  root: string,
  moduleDir: string,
  variant: string,
  format: "apk" | "aab" | "aar",
  startedAt?: number,
): AndroidBuildArtifactInfo[] {
  const found = new Map<string, AndroidBuildArtifactInfo>();
  const ext = format === "aab" ? ".aab" : format === "aar" ? ".aar" : ".apk";
  const outputBase = at(moduleDir, format === "aab" ? "build/outputs/bundle" : format === "aar" ? "build/outputs/aar" : "build/outputs/apk");
  const variantLower = variant.toLowerCase();

  const recordFile = (rel: string, meta?: { applicationId?: string; versionName?: string; versionCode?: number; variant?: string }) => {
    try {
      const abs = resolveWithin(root, rel);
      const st = statSync(abs);
      if (!st.isFile()) return;
      found.set(rel, {
        sourcePath: rel,
        name: basename(rel),
        kind: format,
        variant: meta?.variant ?? variant,
        applicationId: meta?.applicationId,
        versionName: meta?.versionName,
        versionCode: meta?.versionCode,
        sizeBytes: st.size,
        mtimeMs: st.mtimeMs,
      });
    } catch { /* File may not exist or lie outside workspace. */ }
  };

  const scan = (rel: string, depth: number) => {
    if (depth > 5 || found.size >= 32) return;
    let dir;
    try {
      const abs = resolveWithin(root, rel);
      if (!lstatSync(abs).isDirectory()) return;
      dir = opendirSync(abs);
    } catch { return; }
    try {
      for (let item; (item = dir.readSync()) !== null;) {
        const child = at(rel, item.name);
        if (item.isDirectory()) {
          scan(child, depth + 1);
        } else if (item.isFile() && item.name === "output-metadata.json") {
          const text = readText(root, child, 256 * 1024);
          if (!text) continue;
          try {
            const doc = JSON.parse(text) as {
              applicationId?: string;
              variantName?: string;
              elements?: { outputFile?: string; versionName?: string; versionCode?: number }[];
            };
            if (doc.variantName && doc.variantName.toLowerCase() !== variantLower) continue;
            for (const element of doc.elements ?? []) {
              if (!element.outputFile || element.outputFile.includes("..") || element.outputFile.includes("/")) continue;
              if (!element.outputFile.endsWith(ext)) continue;
              recordFile(at(rel, element.outputFile), {
                applicationId: typeof doc.applicationId === "string" ? doc.applicationId : undefined,
                versionName: typeof element.versionName === "string" ? element.versionName : undefined,
                versionCode: typeof element.versionCode === "number" ? element.versionCode : undefined,
                variant: doc.variantName ?? variant,
              });
            }
          } catch { /* Ignore malformed metadata and fall back to file scan. */ }
        } else if (item.isFile() && item.name.endsWith(ext)) {
          if ((variantMatchesPath(child, variant) || (format === "aar" && variant === "androidMain")) && !found.has(child)) {
            recordFile(child);
          }
        }
      }
    } finally { dir.closeSync(); }
  };

  scan(outputBase, 0);

  // If no variant-specific match found (e.g. custom archive name), collect freshly modified APK/AAB files
  if (!found.size && startedAt !== undefined) {
    const scanFresh = (rel: string, depth: number) => {
      if (depth > 5 || found.size >= 16) return;
      let dir;
      try { dir = opendirSync(resolveWithin(root, rel)); }
      catch { return; }
      try {
        for (let item; (item = dir.readSync()) !== null;) {
          const child = at(rel, item.name);
          if (item.isDirectory()) scanFresh(child, depth + 1);
          else if (item.isFile() && item.name.endsWith(ext)) {
            try {
              const st = statSync(resolveWithin(root, child));
              if (st.isFile() && st.mtimeMs >= startedAt - 2000) recordFile(child);
            } catch { /* Ignore */ }
          }
        }
      } finally { dir.closeSync(); }
    };
    scanFresh(outputBase, 0);
  }

  return [...found.values()].sort((a, b) => b.mtimeMs - a.mtimeMs || a.sourcePath.localeCompare(b.sourcePath));
}
