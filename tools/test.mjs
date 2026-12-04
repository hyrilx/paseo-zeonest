import { readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { projectRoot } from "./features.mjs";

const PACKAGE_TEST_SUFFIX = path.join("tests", "package.test.ts");

/** Fixtures and helper files never become tests just because they contain .test.ts. */
export async function discoverTests(root = projectRoot, options = {}) {
  const { includePackage = true, filters = [] } = options;
  const files = [];
  async function walk(directory, insideTests = false) {
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || ["fixtures", "node_modules"].includes(entry.name)) continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file, insideTests || entry.name === "tests");
      else if (entry.isFile() && insideTests && /\.test\.[cm]?[jt]sx?$/.test(entry.name)) files.push(file);
    }
  }
  await walk(path.join(root, "tests"), true);
  await walk(path.join(root, "features"));
  const sorted = files.sort();
  const activeFilters = filters.map((item) => item.trim().toLowerCase()).filter(Boolean);
  return sorted.filter((file) => {
    const relative = path.relative(root, file).replaceAll(path.sep, "/").toLowerCase();
    const isPackageTest = file.endsWith(PACKAGE_TEST_SUFFIX);
    if (activeFilters.length > 0) {
      return activeFilters.some((needle) =>
        needle.startsWith("tests/") || needle.startsWith("features/")
          ? relative.startsWith(needle)
          : relative.includes(needle),
      );
    }
    if (!includePackage && isPackageTest) return false;
    return true;
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const rawArgs = process.argv.slice(2);
    const includePackage = rawArgs.includes("--all") || rawArgs.includes("--include-package");
    const filters = rawArgs.filter((arg) => arg !== "--all" && arg !== "--include-package" && arg !== "--");
    const files = await discoverTests(projectRoot, { includePackage, filters });
    if (!files.length) {
      throw new Error(filters.length
        ? `No tests matched filters: ${filters.join(", ")}`
        : "No tests discovered");
    }
    const result = spawnSync(process.execPath, ["--import", "tsx", "--test", ...files], { cwd: projectRoot, stdio: "inherit" });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
