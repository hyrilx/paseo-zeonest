import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, resolve } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { uiPreferences, type BrowseDirectoryResult, type DirectoryStateResult, type ProjectDirectoryEntry, type RecentDirectoryEntry, type SaveScreenPrefsResult, type UiPreferences } from "../shared/contracts";
import { missing, readBounded } from "./paths";

const MAX_RECENT_DIRECTORIES = 12;
const MAX_PREFERENCE_DIRECTORIES = 24;
const MAX_BROWSE_ENTRIES = 300;
const MAX_WORKSPACES = 10_000;
const BUILD_MARKER_FILES = [
  "package.json",
  "Cargo.toml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "CMakeLists.txt",
  "src-tauri",
];

const screenStateSchema = z.object({
  version: z.literal(1),
  lastDirectory: z.string().min(1).max(2048).optional(),
  recentDirectories: z.array(z.string().min(1).max(2048)).max(MAX_RECENT_DIRECTORIES).default([]),
  preferences: z.record(z.string(), uiPreferences).default({}),
});

type ScreenState = z.infer<typeof screenStateSchema>;

export function expandUserPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f]/u.test(trimmed)) {
    throw new Error("目录路径无效");
  }
  const home = homedir();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(home, trimmed.slice(2));
  }
  return trimmed;
}

export function resolveDirectoryPath(raw: string): string {
  const expanded = expandUserPath(raw);
  if (!isAbsolute(expanded)) {
    throw new Error("请输入绝对路径或以 ~ 开头的路径");
  }
  const normalized = resolve(expanded);
  let real: string;
  try {
    real = realpathSync(normalized);
  } catch (error) {
    if (missing(error)) throw new Error(`目录不存在：${normalized}`);
    throw new Error(`无法访问目录：${normalized}`);
  }
  try {
    if (!lstatSync(real).isDirectory()) {
      throw new Error(`所选路径不是目录：${normalized}`);
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("所选路径不是目录")) throw error;
    throw new Error(`无法读取目录信息：${normalized}`);
  }
  return real;
}

function tryCanonicalDirectory(raw: string): { path: string; exists: boolean } {
  try {
    return { path: resolveDirectoryPath(raw), exists: true };
  } catch {
    const trimmed = raw.trim();
    return { path: trimmed || raw, exists: false };
  }
}

function directoryDisplayName(dirPath: string): string {
  const base = basename(dirPath);
  return base || dirPath;
}

function hasBuildMarker(dirPath: string): boolean {
  for (const marker of BUILD_MARKER_FILES) {
    try {
      if (existsSync(join(dirPath, marker))) return true;
    } catch {
      // Ignore permission errors on marker probe.
    }
  }
  return false;
}

function buildBreadcrumbs(dirPath: string): Array<{ name: string; path: string }> {
  const parsed = parse(dirPath);
  const root = parsed.root || "/";
  const crumbs: Array<{ name: string; path: string }> = [{ name: root, path: root }];
  const rest = dirPath.slice(root.length);
  if (!rest) return crumbs;
  const parts = rest.split(/[/\\]+/u).filter(Boolean);
  let acc = root;
  for (const part of parts) {
    acc = join(acc, part);
    crumbs.push({ name: part, path: acc });
  }
  return crumbs;
}

export function browseSystemDirectory(rawPath?: string, showHidden = false): BrowseDirectoryResult {
  const home = homedir();
  const targetRaw = rawPath && rawPath.trim() ? rawPath : home;
  const currentPath = resolveDirectoryPath(targetRaw);
  const parent = dirname(currentPath);
  const parentPath = parent !== currentPath ? parent : null;

  let rawEntries;
  try {
    rawEntries = readdirSync(currentPath, { withFileTypes: true });
  } catch (error) {
    throw new Error(`无法读取目录内容：${error instanceof Error ? error.message : String(error)}`);
  }

  const dirs: Array<{ name: string; path: string }> = [];
  for (const item of rawEntries) {
    if (!showHidden && item.name.startsWith(".")) continue;
    const full = join(currentPath, item.name);
    let isDir = false;
    if (item.isDirectory()) {
      isDir = true;
    } else if (item.isSymbolicLink()) {
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (isDir) {
      dirs.push({ name: item.name, path: full });
    }
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
  const truncated = dirs.length > MAX_BROWSE_ENTRIES;
  const sliced = truncated ? dirs.slice(0, MAX_BROWSE_ENTRIES) : dirs;
  const probeMarkers = sliced.length <= 120;

  return {
    currentPath,
    parentPath,
    homePath: home,
    breadcrumbs: buildBreadcrumbs(currentPath),
    entries: sliced.map((entry) => ({
      name: entry.name,
      path: entry.path,
      hasProjectMarker: probeMarkers ? hasBuildMarker(entry.path) : undefined,
    })),
    truncated,
  };
}

export async function listProjectDirectories(paseo: PluginHandlerContext["paseo"]): Promise<ProjectDirectoryEntry[]> {
  const byPath = new Map<string, ProjectDirectoryEntry>();

  const register = (entry: ProjectDirectoryEntry) => {
    const existing = byPath.get(entry.path);
    if (!existing) {
      byPath.set(entry.path, entry);
      return;
    }
    // Prefer project entry over workspace entry when both share the exact same canonical root.
    if (existing.kind === "workspace" && entry.kind === "project") {
      byPath.set(entry.path, { ...entry, workspaceId: existing.workspaceId ?? entry.workspaceId });
    } else if (!existing.workspaceId && entry.workspaceId) {
      byPath.set(entry.path, { ...existing, workspaceId: entry.workspaceId });
    }
  };

  try {
    if (typeof paseo.projects?.list === "function") {
      const result = await paseo.projects.list();
      for (const proj of result.projects ?? []) {
        if (!proj.projectRootPath) continue;
        const resolved = tryCanonicalDirectory(proj.projectRootPath);
        register({
          path: resolved.path,
          name: proj.projectCustomName?.trim() || proj.projectDisplayName?.trim() || directoryDisplayName(resolved.path),
          kind: "project",
          projectKind: proj.projectKind,
          exists: resolved.exists,
        });
      }
    }
  } catch {
    // Fallback to workspaces list if projects.list is unavailable.
  }

  try {
    if (typeof paseo.workspaces?.list === "function") {
      let cursor: string | undefined;
      const visited = new Set<string>();
      let count = 0;
      do {
        const result = await paseo.workspaces.list({ page: { limit: 200, cursor } });
        for (const ws of result.entries ?? []) {
          if (ws.archivingAt) continue;
          const projectName = ws.projectCustomName?.trim() || ws.projectDisplayName?.trim() || "";
          if (ws.projectRootPath) {
            const rootRes = tryCanonicalDirectory(ws.projectRootPath);
            register({
              path: rootRes.path,
              name: projectName || directoryDisplayName(rootRes.path),
              kind: "project",
              projectKind: ws.projectKind ?? undefined,
              exists: rootRes.exists,
            });
          }
          if (ws.workspaceDirectory) {
            const wsRes = tryCanonicalDirectory(ws.workspaceDirectory);
            const isSameAsProject = ws.projectRootPath && tryCanonicalDirectory(ws.projectRootPath).path === wsRes.path;
            register({
              path: wsRes.path,
              name: isSameAsProject
                ? projectName || ws.title?.trim() || ws.name || directoryDisplayName(wsRes.path)
                : ws.title?.trim() || ws.name || directoryDisplayName(wsRes.path),
              projectName: isSameAsProject ? undefined : projectName || undefined,
              kind: isSameAsProject ? "project" : "workspace",
              projectKind: ws.projectKind ?? undefined,
              workspaceId: ws.id,
              exists: wsRes.exists,
            });
          }
          if (++count > MAX_WORKSPACES) break;
        }
        cursor = result.pageInfo?.hasMore ? result.pageInfo.nextCursor ?? undefined : undefined;
        if (cursor && (visited.has(cursor) || count > MAX_WORKSPACES)) break;
        if (cursor) visited.add(cursor);
      } while (cursor);
    }
  } catch {
    // Ignore workspace listing failures if host does not provide them.
  }

  return [...byPath.values()].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "project" ? -1 : 1;
    if (a.exists !== b.exists) return a.exists ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
  });
}

export class DirectoryStore {
  #state: ScreenState;

  constructor(private readonly dataDir?: string) {
    this.#state = this.#load();
  }

  #filePath(): string | undefined {
    return this.dataDir ? join(this.dataDir, "screen-state.json") : undefined;
  }

  #load(): ScreenState {
    const file = this.#filePath();
    if (!file) return { version: 1, recentDirectories: [], preferences: {} };
    try {
      const raw = readBounded(file, 512 * 1024);
      const parsed = screenStateSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch (error) {
      if (!missing(error)) {
        // Ignore corrupted optional state file and fall back cleanly.
      }
    }
    return { version: 1, recentDirectories: [], preferences: {} };
  }

  #persist() {
    const file = this.#filePath();
    if (!file || !this.dataDir) return;
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(this.#state, null, 2), { flag: "wx", mode: 0o600 });
    try {
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  }

  #recentEntries(): RecentDirectoryEntry[] {
    return this.#state.recentDirectories.map((entry) => {
      const resolved = tryCanonicalDirectory(entry);
      return {
        path: resolved.exists ? resolved.path : entry,
        name: directoryDisplayName(resolved.exists ? resolved.path : entry),
        exists: resolved.exists,
      };
    });
  }

  async getState(paseo: PluginHandlerContext["paseo"]): Promise<DirectoryStateResult> {
    const projects = await listProjectDirectories(paseo);
    const lastRaw = this.#state.lastDirectory;
    let lastDirectory: string | undefined;
    let lastDirectoryValid = false;
    if (lastRaw) {
      const check = tryCanonicalDirectory(lastRaw);
      lastDirectory = check.exists ? check.path : lastRaw;
      lastDirectoryValid = check.exists;
    }
    return {
      lastDirectory,
      lastDirectoryValid,
      homePath: homedir(),
      recentDirectories: this.#recentEntries(),
      projects,
      preferences: { ...this.#state.preferences },
    };
  }

  selectDirectory(rawPath: string) {
    const canonical = resolveDirectoryPath(rawPath);
    const nextRecent = [
      canonical,
      ...this.#state.recentDirectories.filter((item) => item !== canonical),
    ].slice(0, MAX_RECENT_DIRECTORIES);
    this.#state = {
      version: 1,
      lastDirectory: canonical,
      recentDirectories: nextRecent,
      preferences: this.#state.preferences,
    };
    this.#persist();
    return {
      directory: canonical,
      name: directoryDisplayName(canonical),
      recentDirectories: this.#recentEntries(),
    };
  }

  savePreferences(rawPath: string, prefs: UiPreferences): SaveScreenPrefsResult {
    const canonical = resolveDirectoryPath(rawPath);
    const parsed = uiPreferences.parse(prefs);
    const nextPrefs: Record<string, UiPreferences> = {};
    for (const [key, value] of Object.entries(this.#state.preferences)) {
      if (key !== canonical) nextPrefs[key] = value;
    }
    nextPrefs[canonical] = parsed;
    const keys = Object.keys(nextPrefs);
    if (keys.length > MAX_PREFERENCE_DIRECTORIES) {
      for (const oldest of keys.slice(0, keys.length - MAX_PREFERENCE_DIRECTORIES)) {
        delete nextPrefs[oldest];
      }
    }
    this.#state = {
      ...this.#state,
      preferences: nextPrefs,
    };
    this.#persist();
    return {
      directory: canonical,
      preferences: parsed,
    };
  }
}
