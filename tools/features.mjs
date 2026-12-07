import { readdir, readFile, lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const slug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

export const FEATURE_TAG_TAXONOMY = Object.freeze({
  domain: Object.freeze(["对话展示", "效率工具", "观测分析", "开发构建", "配置与服务"]),
  ecosystem: Object.freeze(["通用", "Pi", "Antigravity"]),
  surface: Object.freeze(["时间线", "输入框胶囊", "侧边栏", "工作区面板"]),
});

export const FEATURE_DESCRIPTION_RULES = Object.freeze({
  minLength: 20,
  maxLength: 80,
});

const domainTagSet = new Set(FEATURE_TAG_TAXONOMY.domain);
const ecosystemTagSet = new Set(FEATURE_TAG_TAXONOMY.ecosystem);
const surfaceTagSet = new Set(FEATURE_TAG_TAXONOMY.surface);

export function formatTagTaxonomyHint() {
  return [
    `领域（必选 1 个）: ${FEATURE_TAG_TAXONOMY.domain.join(" / ")}`,
    `生态（必选 1 个）: ${FEATURE_TAG_TAXONOMY.ecosystem.join(" / ")}`,
    `入口（可选 0~1 个）: ${FEATURE_TAG_TAXONOMY.surface.join(" / ")}`,
  ].join("；");
}

function validateDescription(description) {
  if (description !== description.trim()) {
    throw new Error("Feature description must not have leading or trailing whitespace");
  }
  if (/[\r\n]/.test(description)) {
    throw new Error("Feature description must be a single line without line breaks");
  }
  const length = [...description].length;
  if (length < FEATURE_DESCRIPTION_RULES.minLength || length > FEATURE_DESCRIPTION_RULES.maxLength) {
    throw new Error(
      `Feature description length must be between ${FEATURE_DESCRIPTION_RULES.minLength} and ${FEATURE_DESCRIPTION_RULES.maxLength} characters (got ${length})`,
    );
  }
  if (!description.endsWith("。")) {
    throw new Error('Feature description must end with "。"');
  }
}

function validateTags(tags) {
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string" || !tag.trim() || tag !== tag.trim())) {
    throw new Error("Feature tags must be trimmed non-empty strings");
  }
  if (new Set(tags).size !== tags.length) throw new Error("Feature tags must be unique");
  if (tags.length < 2 || tags.length > 3) {
    throw new Error(`Feature tags must contain 2 or 3 governed tags in [领域, 生态, 入口?] order (${formatTagTaxonomyHint()})`);
  }
  const unknown = tags.filter((tag) => !domainTagSet.has(tag) && !ecosystemTagSet.has(tag) && !surfaceTagSet.has(tag));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown feature tag(s): ${unknown.join(", ")}. Allowed taxonomy: ${formatTagTaxonomyHint()}. 若现有词表确实无法表达新功能，请向维护者提出扩充词表。`,
    );
  }
  const domains = tags.filter((tag) => domainTagSet.has(tag));
  const ecosystems = tags.filter((tag) => ecosystemTagSet.has(tag));
  const surfaces = tags.filter((tag) => surfaceTagSet.has(tag));
  if (domains.length !== 1 || ecosystems.length !== 1 || surfaces.length > 1) {
    throw new Error(
      `Feature tags must include exactly 1 领域, 1 生态, and 0~1 入口 (${formatTagTaxonomyHint()})`,
    );
  }
  const canonical = surfaces.length === 1 ? [domains[0], ecosystems[0], surfaces[0]] : [domains[0], ecosystems[0]];
  if (canonical.some((tag, index) => tags[index] !== tag)) {
    throw new Error(`Feature tags must be ordered as [领域, 生态, 入口?]; expected: ${JSON.stringify(canonical)}`);
  }
}

export function validateMetadata(value, directory) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Feature metadata must be an object");
  const expected = ["id", "name", "description", "version", "tags", "author"];
  for (const key of Object.keys(value)) {
    if (!expected.includes(key)) throw new Error("Unknown metadata field: " + key);
  }
  for (const key of ["id", "name", "description", "version", "author"]) {
    if (typeof value[key] !== "string" || !value[key].trim()) throw new Error("Missing feature " + key);
  }
  if (!slug.test(value.id) || value.id === "zeonest" || value.id !== directory) {
    throw new Error("Feature ID must match its kebab-case directory and cannot be zeonest");
  }
  if (!semver.test(value.version)) throw new Error("Feature version must be valid SemVer");
  validateDescription(value.description);
  validateTags(value.tags);
  return Object.fromEntries(expected.map((key) => [key, value[key]]));
}

async function exists(file) {
  try {
    if (!(await lstat(file)).isFile()) throw new Error("Expected a regular file: " + file);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function entry(root, id, runtime, name) {
  const base = "features/" + id + "/" + runtime + "/" + name;
  const candidates = [];
  for (const extension of [".ts", ".tsx"]) {
    if (await exists(path.join(root, base + extension))) candidates.push(base + extension);
  }
  if (candidates.length > 1) throw new Error("Ambiguous feature entry: " + base);
  return candidates[0];
}

export async function loadFeatures(root = projectRoot) {
  let directories;
  try { directories = await readdir(path.join(root, "features"), { withFileTypes: true }); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  const features = [];
  for (const directory of directories.filter((item) => !item.name.startsWith(".")).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (!directory.isDirectory()) throw new Error("Expected a feature directory: " + directory.name);
    const id = directory.name;
    const metadataFile = path.join(root, "features", id, "feature.json");
    if (!await exists(metadataFile)) throw new Error("Missing features/" + id + "/feature.json");
    const readmeFile = path.join(root, "features", id, "README.md");
    if (!await exists(readmeFile)) throw new Error("Missing features/" + id + "/README.md");
    let metadata;
    try { metadata = validateMetadata(JSON.parse(await readFile(metadataFile, "utf8")), id); }
    catch (error) { throw new Error(metadataFile + ": " + error.message, { cause: error }); }
    const client = await entry(root, id, "client", "index");
    const server = await entry(root, id, "server", "index");
    const clientSettings = await entry(root, id, "client", "settings");
    const serverSettings = await entry(root, id, "server", "settings");
    const serverRpc = await entry(root, id, "server", "rpc");
    if (!client && !server) throw new Error("Feature needs a client or server entry: " + id);
    features.push({ metadata, client, server, clientSettings, serverSettings, serverRpc });
  }
  return features;
}

/** Ephemeral, statically typed composition. Never written to the source tree. */
export function renderEntry(features, runtime) {
  if (!["client", "server"].includes(runtime)) throw new Error("Invalid runtime: " + runtime);
  const type = runtime === "client" ? "PluginClient" : "PluginServer";
  const imports = [
    `import type { ${type}Context, ${type}Contribution${runtime === "client" ? ", PluginSettingsScreenContribution" : ""} } from "@getpaseo/plugin/${runtime}";`,
    'import type { FeatureMetadata } from "./shell/shared/catalog";',
    `import { contributeShell } from "./shell/${runtime}/shell";`,
  ];
  const contributions = [];
  const settings = [];
  const rpcs = [];
  features.forEach((feature, index) => {
    const id = JSON.stringify(feature.metadata.id);
    if (feature[runtime]) {
      imports.push(`import feature${index} from ${JSON.stringify("./" + feature[runtime])};`);
      contributions.push(`${id}: feature${index}`);
    }
    if (feature[runtime + "Settings"]) {
      imports.push(`import settings${index} from ${JSON.stringify("./" + feature[runtime + "Settings"])};`);
      settings.push(`${id}: settings${index}`);
    }
    if (runtime === "server" && feature.serverRpc) {
      imports.push(`import rpc${index} from ${JSON.stringify("./" + feature.serverRpc)};`);
      rpcs.push(`${id}: rpc${index}`);
    }
  });
  return imports.join("\n") + "\n"
    + `export const featureCatalog: readonly FeatureMetadata[] = ${JSON.stringify(features.map(({ metadata }) => metadata))};\n`
    + `export const featureContributions: Readonly<Record<string, ${type}Contribution>> = {${contributions.join(",")}};\n`
    + (runtime === "client"
      ? `export const featureSettingsScreens: Readonly<Record<string, PluginSettingsScreenContribution>> = {${settings.join(",")}};\n`
      : `export const featureSettingsContributions: Readonly<Record<string, PluginServerContribution>> = {${settings.join(",")}};\n`
        + `export const featureRpcContributions: Readonly<Record<string, PluginServerContribution>> = {${rpcs.join(",")}};\n`)
    + `export default function contribute(context: ${type}Context) {\n`
    + `  return contributeShell(context, featureCatalog, featureContributions, ${runtime === "client" ? "featureSettingsScreens" : "featureSettingsContributions, featureRpcContributions"});\n}\n`;
}
