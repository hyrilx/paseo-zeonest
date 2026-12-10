import { execFileSync } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadFeatures, projectRoot } from "./features.mjs";
import { readLockedSdkVersion } from "./new-feature.mjs";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ADR_FILENAME = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const TEST_FILE = /\.test\.(?:ts|tsx|js|mjs)$/;

export const REQUIRED_SPEC_SECTIONS = Object.freeze([
  "领域术语与边界",
  "运行端与宿主契约",
  "核心不变量",
  "决策与否决记录",
]);

export const MAX_SPEC_LINES = 220;
export const MIN_ACTIVE_SPEC_LINES = 80;

async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
}

function detectGitBranch(root) {
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return branch || null;
  } catch {
    return null;
  }
}

export function parseFrontmatter(content, label) {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    throw new Error(`${label}: missing YAML frontmatter (expected opening --- on line 1)`);
  }
  const closingIndex = normalized.indexOf("\n---\n", 4);
  if (closingIndex === -1) {
    throw new Error(`${label}: unterminated YAML frontmatter (missing closing ---)`);
  }
  const rawBlock = normalized.slice(4, closingIndex);
  const body = normalized.slice(closingIndex + 5);
  /** @type {Record<string, string>} */
  const fields = {};
  for (const rawLine of rawBlock.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) {
      throw new Error(`${label}: invalid frontmatter entry ${JSON.stringify(rawLine)}`);
    }
    const key = line.slice(0, colon).trim();
    let value = line.slice(colon + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2)
      || (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    fields[key] = value;
  }
  return { fields, body };
}

function stripCodeFromMarkdown(markdown) {
  return markdown
    .replace(/\r\n/g, "\n")
    .replace(/^(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?\n(?:`{3,}|~{3,})[ \t]*$/gm, "")
    .replace(/`[^`\n]+`/g, "");
}

function extractMarkdownLinks(markdown) {
  const clean = stripCodeFromMarkdown(markdown);
  const links = [];
  const pattern = /!?\[[^\]]*\]\(([^)]+)\)/g;
  for (const match of clean.matchAll(pattern)) {
    const inner = match[1]?.trim() ?? "";
    if (!inner) continue;
    const rawTarget = inner.startsWith("<") && inner.includes(">")
      ? inner.slice(1, inner.indexOf(">")).trim()
      : inner.split(/\s+/)[0] ?? "";
    if (rawTarget) links.push(rawTarget);
  }
  return links;
}

async function validateMarkdownLinks(root, absFile, content) {
  const relFile = path.relative(root, absFile).split(path.sep).join("/");
  const links = extractMarkdownLinks(content);
  const resolvedTargets = [];
  for (const rawTarget of links) {
    if (rawTarget.startsWith("#")) continue;
    if (/^file:/i.test(rawTarget)) {
      throw new Error(`${relFile}: machine-local file:// link is forbidden in committed docs (${rawTarget}); use a relative path`);
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawTarget)) continue;
    const withoutFragment = rawTarget.split("#")[0]?.split("?")[0] ?? "";
    if (!withoutFragment) continue;
    const decoded = decodeURIComponent(withoutFragment);
    if (decoded.startsWith("/tmp/") || decoded === "/tmp" || decoded.startsWith("/var/folders/")) {
      throw new Error(`${relFile}: ephemeral temporary path link is forbidden (${rawTarget})`);
    }
    if (decoded.startsWith("/")) {
      throw new Error(`${relFile}: absolute filesystem link is forbidden (${rawTarget}); use a relative path`);
    }
    const target = path.resolve(path.dirname(absFile), decoded);
    const relativeToRoot = path.relative(root, target);
    if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
      throw new Error(`${relFile}: link escapes repository root (${rawTarget})`);
    }
    if (!(await pathExists(target))) {
      throw new Error(`${relFile}: broken relative link ${JSON.stringify(rawTarget)} (missing ${relativeToRoot.split(path.sep).join("/")})`);
    }
    resolvedTargets.push(target);
  }
  return resolvedTargets;
}

async function walkMarkdownFiles(dir) {
  if (!(await pathExists(dir))) return [];
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walkMarkdownFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push(full);
    }
  }
  return out.sort();
}

function parseSectionMap(body) {
  const normalized = body.replace(/\r\n/g, "\n");
  /** @type {Map<string, string>} */
  const sections = new Map();
  const matches = [...normalized.matchAll(/^##[ \t]+(.+?)[ \t]*$/gm)];
  for (let i = 0; i < matches.length; i += 1) {
    const heading = matches[i][1].trim();
    const start = (matches[i].index ?? 0) + matches[i][0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? normalized.length) : normalized.length;
    sections.set(heading, normalized.slice(start, end));
  }
  return sections;
}

function extractTopLevelListItems(sectionMarkdown) {
  const withoutFences = sectionMarkdown
    .replace(/\r\n/g, "\n")
    .replace(/^(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?\n(?:`{3,}|~{3,})[ \t]*$/gm, "");
  /** @type {string[]} */
  const items = [];
  let current = null;
  for (const line of withoutFences.split("\n")) {
    if (/^(?:[-*+]|\d+\.)[ \t]+/.test(line)) {
      if (current !== null) items.push(current);
      current = line;
    } else if (current !== null) {
      if (/^#{1,6}[ \t]+/.test(line)) {
        items.push(current);
        current = null;
      } else {
        current += "\n" + line;
      }
    }
  }
  if (current !== null) items.push(current);
  return items;
}

async function validateAdrDirectory(root, filesToLinkCheck) {
  const adrDir = path.join(root, "docs", "adr");
  const indexFile = path.join(adrDir, "README.md");
  if (!(await pathExists(indexFile))) {
    throw new Error("Missing docs/adr/README.md index");
  }
  filesToLinkCheck.add(indexFile);

  const entries = (await readdir(adrDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "README.md" && !entry.name.startsWith("_"))
    .map((entry) => entry.name)
    .sort();

  /** @type {Map<string, { file: string; status: string; supersedes: string[]; supersededBy: string | null }>} */
  const records = new Map();

  for (let index = 0; index < entries.length; index += 1) {
    const fileName = entries[index];
    const rel = `docs/adr/${fileName}`;
    const match = ADR_FILENAME.exec(fileName);
    if (!match) {
      throw new Error(`${rel}: invalid ADR filename (expected NNNN-kebab-case.md)`);
    }
    const number = match[1];
    const expectedNumber = String(index + 1).padStart(4, "0");
    if (records.has(number)) {
      throw new Error(`${rel}: duplicate ADR number ${number}`);
    }
    if (number !== expectedNumber) {
      throw new Error(`${rel}: non-sequential ADR number ${number} (expected ${expectedNumber})`);
    }
    const absPath = path.join(adrDir, fileName);
    filesToLinkCheck.add(absPath);
    const content = await readFile(absPath, "utf8");
    const { fields } = parseFrontmatter(content, rel);

    if (fields.adr !== number) {
      throw new Error(`${rel}: frontmatter adr ${JSON.stringify(fields.adr)} does not match filename prefix ${number}`);
    }
    if (!fields.title || !fields.title.trim()) {
      throw new Error(`${rel}: frontmatter title must be non-empty`);
    }
    if (fields.status !== "accepted" && fields.status !== "superseded") {
      throw new Error(`${rel}: frontmatter status must be "accepted" or "superseded" (got ${JSON.stringify(fields.status)})`);
    }
    if (!fields.date || !ISO_DATE.test(fields.date)) {
      throw new Error(`${rel}: frontmatter date must be YYYY-MM-DD (got ${JSON.stringify(fields.date)})`);
    }

    const supersedes = fields.supersedes
      ? fields.supersedes.split(",").map((item) => item.trim()).filter(Boolean)
      : [];
    const supersededBy = fields.supersededBy ? fields.supersededBy.trim() : null;

    if (fields.status === "superseded" && !supersededBy) {
      throw new Error(`${rel}: status is "superseded" but frontmatter supersededBy is missing`);
    }
    if (fields.status === "accepted" && supersededBy) {
      throw new Error(`${rel}: status is "accepted" so frontmatter supersededBy must not be set`);
    }

    records.set(number, { file: fileName, status: fields.status, supersedes, supersededBy });
  }

  for (const [number, record] of records.entries()) {
    const rel = `docs/adr/${record.file}`;
    if (record.supersededBy) {
      const target = records.get(record.supersededBy);
      if (!target || record.supersededBy === number) {
        throw new Error(`${rel}: supersededBy points to unknown or self ADR ${JSON.stringify(record.supersededBy)}`);
      }
      if (!target.supersedes.includes(number)) {
        throw new Error(`${rel}: supersededBy points to ${record.supersededBy}, but docs/adr/${target.file} does not list ${number} in supersedes`);
      }
    }
    for (const oldId of record.supersedes) {
      const oldRecord = records.get(oldId);
      if (!oldRecord || oldId === number) {
        throw new Error(`${rel}: supersedes points to unknown or self ADR ${JSON.stringify(oldId)}`);
      }
      if (oldRecord.status !== "superseded" || oldRecord.supersededBy !== number) {
        throw new Error(`${rel}: supersedes ${oldId}, so docs/adr/${oldRecord.file} must have status: superseded and supersededBy: "${number}"`);
      }
    }
  }

  const indexContent = await readFile(indexFile, "utf8");
  const indexRows = [...indexContent.matchAll(/^\|\s*\[(\d{4})\]\(([^)]+)\)\s*\|\s*([^|]+?)\s*\|\s*`?(accepted|superseded)`?\s*\|/gm)];
  const indexedFiles = new Map();
  for (const row of indexRows) {
    const [, id, linkedFile, , rowStatus] = row;
    if (indexedFiles.has(id)) {
      throw new Error(`docs/adr/README.md: duplicate index entry for ADR ${id}`);
    }
    indexedFiles.set(id, { file: linkedFile.trim(), status: rowStatus });
  }

  for (const [number, record] of records.entries()) {
    const indexed = indexedFiles.get(number);
    if (!indexed) {
      throw new Error(`docs/adr/README.md: missing index table row for ADR ${number} (${record.file})`);
    }
    if (indexed.file !== record.file) {
      throw new Error(`docs/adr/README.md: ADR ${number} links to ${JSON.stringify(indexed.file)} instead of ${JSON.stringify(record.file)}`);
    }
    if (indexed.status !== record.status) {
      throw new Error(`docs/adr/README.md: ADR ${number} status is ${JSON.stringify(indexed.status)} but frontmatter is ${JSON.stringify(record.status)}`);
    }
  }
  for (const [indexedId, indexed] of indexedFiles.entries()) {
    if (!records.has(indexedId)) {
      throw new Error(`docs/adr/README.md: index references non-existent ADR ${indexedId} (${indexed.file})`);
    }
  }

  return records.size;
}

async function validateFeatureSpecs(
  root,
  expectedSdkBaseline,
  strictSdkBaseline,
  forbidTempDrafts,
  warnings,
  filesToLinkCheck,
) {
  const features = await loadFeatures(root);
  let specCount = 0;

  for (const feature of features) {
    const id = feature.metadata.id;
    const readmePath = path.join(root, "features", id, "README.md");
    if (await pathExists(readmePath)) {
      filesToLinkCheck.add(readmePath);
    }

    const docsDir = path.join(root, "features", id, "docs");
    if (!(await pathExists(docsDir))) {
      throw new Error(`features/${id}/docs/spec.md is required for every feature (missing features/${id}/docs/)`);
    }

    const directEntries = await readdir(docsDir, { withFileTypes: true });
    for (const entry of directEntries) {
      if (entry.isFile() && entry.name.toLowerCase() === "spec.md" && entry.name !== "spec.md") {
        throw new Error(`features/${id}/docs/${entry.name}: filename must be lowercase "spec.md"`);
      }
    }

    const archiveDir = path.join(docsDir, "archive");
    if (await pathExists(archiveDir)) {
      for (const archiveFile of await walkMarkdownFiles(archiveDir)) {
        const relArchive = path.relative(root, archiveFile).split(path.sep).join("/");
        const headLines = (await readFile(archiveFile, "utf8")).split(/\r?\n/).slice(0, 20).join("\n");
        if (!/Status:\s*Historical/i.test(headLines)) {
          throw new Error(`${relArchive}: archived document must include "Status: Historical" within the first 20 lines`);
        }
      }
    }

    const hasSpec = directEntries.some((entry) => entry.isFile() && entry.name === "spec.md");
    if (!hasSpec) {
      throw new Error(`features/${id}/docs/spec.md is required for every feature`);
    }

    specCount += 1;
    const specPath = path.join(docsDir, "spec.md");
    const relSpec = `features/${id}/docs/spec.md`;
    const content = await readFile(specPath, "utf8");
    const lineCount = content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").length;
    if (lineCount > MAX_SPEC_LINES) {
      throw new Error(`${relSpec}: ${lineCount} lines exceeds ${MAX_SPEC_LINES}-line budget; keep only contracts/invariants and move historical notes to archive/`);
    }

    const { fields, body } = parseFrontmatter(content, relSpec);
    if (fields.feature !== id) {
      throw new Error(`${relSpec}: frontmatter feature ${JSON.stringify(fields.feature)} must match directory ID ${JSON.stringify(id)}`);
    }
    if (fields.status !== "draft" && fields.status !== "active") {
      throw new Error(`${relSpec}: frontmatter status must be "draft" or "active" (got ${JSON.stringify(fields.status)})`);
    }
    if (forbidTempDrafts && fields.status === "draft") {
      throw new Error(`${relSpec}: frontmatter status is still "draft"; finalize contract and set status: active before merging`);
    }
    if (fields.status === "active" && lineCount < MIN_ACTIVE_SPEC_LINES) {
      warnings.push(
        `${relSpec}: active spec has ${lineCount} lines (recommended ${MIN_ACTIVE_SPEC_LINES}..${MAX_SPEC_LINES} lines)`,
      );
    }
    if (!fields.sdkBaseline || !SEMVER.test(fields.sdkBaseline)) {
      throw new Error(`${relSpec}: frontmatter sdkBaseline must be a valid SemVer (got ${JSON.stringify(fields.sdkBaseline)})`);
    }
    if (fields.sdkBaseline !== expectedSdkBaseline) {
      const msg = `${relSpec}: sdkBaseline (${fields.sdkBaseline}) lags behind package.json @getpaseo/plugin (${expectedSdkBaseline}); review historical SDK workarounds`;
      if (strictSdkBaseline) throw new Error(msg);
      warnings.push(msg);
    }
    if (!fields.updated || !ISO_DATE.test(fields.updated)) {
      throw new Error(`${relSpec}: frontmatter updated must be YYYY-MM-DD (got ${JSON.stringify(fields.updated)})`);
    }

    const sections = parseSectionMap(body);
    for (const requiredHeading of REQUIRED_SPEC_SECTIONS) {
      if (!sections.has(requiredHeading)) {
        throw new Error(`${relSpec}: missing required section "## ${requiredHeading}"`);
      }
    }

    const invariantSection = sections.get("核心不变量") ?? "";
    const invariantTargets = await validateMarkdownLinks(root, specPath, invariantSection);
    const invariantItems = extractTopLevelListItems(invariantSection);
    const hasBoundTest = invariantTargets.some((target) => TEST_FILE.test(path.basename(target)));
    if (!hasBoundTest || invariantItems.length === 0) {
      throw new Error(`${relSpec}: "## 核心不变量" must bind at least one relative link to an existing *.test.ts(x) file`);
    }
    for (let itemIndex = 0; itemIndex < invariantItems.length; itemIndex += 1) {
      const itemTargets = await validateMarkdownLinks(root, specPath, invariantItems[itemIndex]);
      const itemHasTest = itemTargets.some((target) => TEST_FILE.test(path.basename(target)));
      if (!itemHasTest) {
        throw new Error(
          `${relSpec}: invariant item #${itemIndex + 1} in "## 核心不变量" must bind at least one relative link to an existing *.test.ts(x) file`,
        );
      }
    }

    // Every feature maintains docs/spec.md; all non-archived and non-temporary markdown files in its docs/ are active contracts.
    for (const docFile of await walkMarkdownFiles(docsDir)) {
      const relFromDocs = path.relative(docsDir, docFile).split(path.sep);
      if (relFromDocs[0] === "archive") continue;
      if (path.basename(docFile).startsWith("_")) continue;
      filesToLinkCheck.add(docFile);
    }
  }

  return { specCount, featureCount: features.length };
}

export async function checkDocs(root = projectRoot, options = {}) {
  const expectedSdkBaseline = options.sdkBaseline ?? readLockedSdkVersion(root);
  const branch = options.branch !== undefined ? options.branch : detectGitBranch(root);
  const forbidTempDrafts =
    options.forbidTempDrafts
    ?? (branch === "main" || (typeof branch === "string" && branch.startsWith("chore/integrate-")));
  const strictSdkBaseline = Boolean(options.strictSdkBaseline);

  const candidateMdFiles = [
    ...(await walkMarkdownFiles(path.join(root, "docs"))),
    ...(await walkMarkdownFiles(path.join(root, "features"))),
  ];
  const tempDrafts = candidateMdFiles
    .filter((file) => path.basename(file).startsWith("_"))
    .map((file) => path.relative(root, file).split(path.sep).join("/"))
    .sort();

  if (forbidTempDrafts && tempDrafts.length > 0) {
    throw new Error(
      `Temporary plan/draft files must be distilled into spec.md or docs/adr/ and deleted before merging (${tempDrafts.join(", ")})`,
    );
  }

  /** @type {Set<string>} */
  const filesToLinkCheck = new Set();
  /** @type {string[]} */
  const warnings = [];

  for (const rootDoc of ["README.md", "AGENTS.md", "OVERVIEW.md"]) {
    const full = path.join(root, rootDoc);
    if (await pathExists(full)) filesToLinkCheck.add(full);
  }
  for (const agentDoc of await walkMarkdownFiles(path.join(root, ".agents"))) {
    filesToLinkCheck.add(agentDoc);
  }
  for (const docFile of await walkMarkdownFiles(path.join(root, "docs"))) {
    const relParts = path.relative(path.join(root, "docs"), docFile).split(path.sep);
    if (relParts.includes("archive") || path.basename(docFile).startsWith("_")) continue;
    filesToLinkCheck.add(docFile);
  }

  const adrCount = await validateAdrDirectory(root, filesToLinkCheck);
  const { specCount, featureCount } = await validateFeatureSpecs(
    root,
    expectedSdkBaseline,
    strictSdkBaseline,
    forbidTempDrafts,
    warnings,
    filesToLinkCheck,
  );

  for (const file of [...filesToLinkCheck].sort()) {
    const content = await readFile(file, "utf8");
    await validateMarkdownLinks(root, file, content);
  }

  return {
    adrCount,
    specCount,
    featureCount,
    tempDrafts,
    warnings,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const forbidTempDrafts = process.argv.includes("--forbid-temp") ? true : undefined;
    const strictSdkBaseline = process.argv.includes("--strict-sdk");
    const result = await checkDocs(projectRoot, { forbidTempDrafts, strictSdkBaseline });
    for (const warning of result.warnings) {
      console.warn(`[docs:check] warning: ${warning}`);
    }
    if (result.tempDrafts.length > 0) {
      console.log(`[docs:check] active branch draft files (must be removed before main): ${result.tempDrafts.join(", ")}`);
    }
    console.log(
      `Docs check passed: ${result.adrCount} ADRs verified, feature specs ${result.specCount}/${result.featureCount} verified.`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
