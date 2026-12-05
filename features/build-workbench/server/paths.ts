import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";
export const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
};

export function workspaceRoot(directory: string) {
  if (!isAbsolute(directory)) throw new Error("宿主返回的工作区目录无效");
  const path = realpathSync(directory);
  if (!lstatSync(path).isDirectory()) throw new Error("工作区目录不存在");
  return path;
}

export function resolveWithin(root: string, rel: string) {
  if (rel === ".") return root;
  if (rel.length > 1024 || /[\\:\x00-\x1f\x7f]/u.test(rel) || rel.split("/").some((p) => !p || p === "." || p === "..")) {
    throw new Error("路径必须是工作区内的相对路径");
  }
  const parts = rel.split("/");
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    try {
      if (lstatSync(path).isSymbolicLink()) throw new Error("不读取符号链接：" + rel);
    } catch (e) {
      if (!missing(e)) throw e;
    }
  }
  if (!inside(root, path) || path !== resolve(root, rel)) throw new Error("路径超出工作区");
  return path;
}

export const at = (project: string, name: string) => project === "." ? name : project + "/" + name;

export function* parentDirectories(directory: string) {
  for (let dir = dirname(directory); dir !== directory; dir = dirname(directory)) {
    yield dir;
    directory = dir;
  }
}

// Ancestor manifests can change native project ownership. Read only these small
// declarations to decide scope; never use an outside directory for execution.
export function readDeclaration(directory: string, file: string) {
  try { return readBounded(realpathSync(join(directory, file)), 512 * 1024); }
  catch (error) { if (!missing(error)) throw error; }
}

export function readBounded(path: string, max: number) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) throw new Error("文件不是普通文件或超过读取上限");
    const buf = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < buf.length) {
      const count = readSync(fd, buf, offset, buf.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset > stat.size) throw new Error("读取期间文件发生变化，请重试");
    return buf.toString("utf8", 0, offset);
  } finally { closeSync(fd); }
}

export function readText(root: string, rel: string, max = 512 * 1024): string | undefined {
  try {
    return readBounded(resolveWithin(root, rel), max);
  } catch (e) {
    if (missing(e)) return undefined;
    throw e;
  }
}

const alwaysSkipped = new Set([
  "node_modules", "target", "dist", "build", "vendor", "Pods", "DerivedData",
  "res", "assets", "generated", "out", "fixtures", "__tests__",
]);
const moduleManifests = new Set([
  "package.json", "Cargo.toml", "build.gradle", "build.gradle.kts", "CMakeLists.txt",
]);
const moduleSourceDirs = new Set(["src", "test", "tests"]);

function hasSubdir(root: string, rel: string, child: string): boolean {
  try {
    return lstatSync(resolveWithin(root, at(rel, child))).isDirectory();
  } catch {
    return false;
  }
}

export function projectDirs(root: string) {
  let limited = false;
  let count = 0;
  const dirs = ["."];
  for (let i = 0; i < dirs.length && count < 8192 && dirs.length < 512; i++) {
    const rel = dirs[i]!;
    if (rel !== "." && rel.split("/").length >= 6) { limited = true; continue; }
    try {
      const dir = opendirSync(resolveWithin(root, rel));
      const subdirs: string[] = [];
      let hasManifest = false;
      try {
        for (let item; (item = dir.readSync()) !== null;) {
          if (++count > 8192) { limited = true; break; }
          if (item.isFile() && moduleManifests.has(item.name)) hasManifest = true;
          else if (item.isDirectory() && !item.name.startsWith(".") && !alwaysSkipped.has(item.name)) subdirs.push(item.name);
        }
      } finally { dir.closeSync(); }
      for (const name of subdirs) {
        if (dirs.length >= 512) { limited = true; break; }
        // Inside an already-discovered subproject module, src/ and test(s)/ are source trees, not nested projects.
        if (rel !== "." && hasManifest && moduleSourceDirs.has(name)) continue;
        // At root, only skip src/ when it follows the standard JVM/Android src/main layout.
        if (rel === "." && hasManifest && name === "src" && hasSubdir(root, "src", "main")) continue;
        dirs.push(at(rel, name));
      }
    } catch { limited = true; }
  }
  return { dirs, limited };
}
