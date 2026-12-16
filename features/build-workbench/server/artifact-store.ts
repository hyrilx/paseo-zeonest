import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { rememberedArtifact, type Adapter, type ArtifactKind, type RememberedArtifact } from "../shared/contracts";
import { digest, inside, missing, readBounded, resolveWithin } from "./paths";

const MAX_UNPINNED = 24;
const MAX_TOTAL = 80;
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_HASH_BYTES = 64 * 1024 * 1024;
const MAX_INDEX_BYTES = 4 * 1024 * 1024;

const indexDocument = z.object({
  version: z.literal(1),
  items: z.array(rememberedArtifact).max(MAX_TOTAL),
});

export type ArtifactRecordInput = {
  runId: string;
  runSequence: number;
  adapter: Adapter;
  project: string;
  targetName: string;
  module?: string;
  variant?: string;
  applicationId?: string;
  launcherActivity?: string;
  versionName?: string;
  versionCode?: number;
  kind: ArtifactKind;
  name?: string;
  sourcePath: string;
  archive?: boolean;
  note?: string;
};

function sanitizeFileName(name: string): string {
  const safe = basename(name).replace(/[^A-Za-z0-9._-]/gu, "_");
  return safe && safe !== "." && safe !== ".." ? safe.slice(0, 128) : "artifact";
}

function hashSmallFile(path: string, size: number): string | undefined {
  if (size > MAX_HASH_BYTES) return undefined;
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return undefined;
  }
}

export class ArtifactStore {
  readonly #migrated = new Set<string>();

  constructor(private readonly directory: string) {}

  #wsDir(workspaceId: string) {
    return join(this.directory, digest(workspaceId));
  }

  #indexFile(workspaceId: string) {
    return join(this.#wsDir(workspaceId), "index.json");
  }

  #filesDir(workspaceId: string) {
    return join(this.#wsDir(workspaceId), "files");
  }

  #resolveStoredPath(workspaceId: string, storedPath?: string): string | undefined {
    if (!storedPath) return undefined;
    if (isAbsolute(storedPath)) {
      return inside(this.directory, storedPath) ? storedPath : undefined;
    }
    const candidate = join(this.#wsDir(workspaceId), storedPath);
    return inside(this.#wsDir(workspaceId), candidate) ? candidate : undefined;
  }

  #readStrict(workspaceId: string): { items: RememberedArtifact[]; present: boolean; corrupt: boolean } {
    const file = this.#indexFile(workspaceId);
    if (!existsSync(file)) return { items: [], present: false, corrupt: false };
    try {
      const raw = readBounded(file, MAX_INDEX_BYTES);
      return { items: indexDocument.parse(JSON.parse(raw)).items, present: true, corrupt: false };
    } catch {
      return { items: [], present: true, corrupt: true };
    }
  }

  #read(workspaceId: string): RememberedArtifact[] {
    return this.#readStrict(workspaceId).items;
  }

  #write(workspaceId: string, items: RememberedArtifact[]) {
    const dir = this.#wsDir(workspaceId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = this.#indexFile(workspaceId);
    const temp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, items }), { flag: "wx", mode: 0o600 });
    try { renameSync(temp, file); }
    finally { rmSync(temp, { force: true }); }
  }

  #applyRetention(combined: RememberedArtifact[]): { kept: RememberedArtifact[]; evicted: RememberedArtifact[] } {
    const kept: RememberedArtifact[] = [];
    const evicted: RememberedArtifact[] = [];
    let unpinnedCount = 0;

    for (const item of combined) {
      if (kept.length >= MAX_TOTAL) {
        evicted.push(item);
        continue;
      }
      if (item.pinned) {
        kept.push(item);
      } else if (unpinnedCount < MAX_UNPINNED) {
        unpinnedCount++;
        kept.push(item);
      } else {
        evicted.push(item);
      }
    }
    return { kept, evicted };
  }

  #ensureMigrated(workspaceId: string, legacyIds?: readonly string[]) {
    if (!legacyIds?.length) return;
    const targetDir = this.#wsDir(workspaceId);
    const canonicalRead = this.#readStrict(workspaceId);
    if (canonicalRead.corrupt) return;

    let merged = [...canonicalRead.items];
    const seenIds = new Set(merged.map((item) => item.id));
    let changed = false;
    const cleanupDirs: string[] = [];

    for (const legacyId of legacyIds) {
      if (!legacyId || legacyId === workspaceId) continue;
      const migrationKey = `${workspaceId}\0${legacyId}`;
      if (this.#migrated.has(migrationKey)) continue;
      this.#migrated.add(migrationKey);
      const legacyDir = this.#wsDir(legacyId);
      if (legacyDir === targetDir || !existsSync(legacyDir)) continue;
      const legacyRead = this.#readStrict(legacyId);
      // Do not touch corrupt legacy directories to avoid discarding user data.
      if (legacyRead.corrupt) continue;
      if (!legacyRead.present) continue;

      for (const item of legacyRead.items) {
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        let nextStoredPath = item.storedPath;
        const oldAbs = this.#resolveStoredPath(legacyId, item.storedPath);
        if (oldAbs && existsSync(oldAbs)) {
          try {
            const safeName = sanitizeFileName(basename(oldAbs));
            const relDest = join("files", item.id, safeName);
            const absDest = join(targetDir, relDest);
            if (oldAbs !== absDest) {
              mkdirSync(dirname(absDest), { recursive: true, mode: 0o700 });
              try { renameSync(oldAbs, absDest); }
              catch { copyFileSync(oldAbs, absDest); }
            }
            nextStoredPath = relDest;
          } catch {
            nextStoredPath = undefined;
          }
        } else if (item.storedPath) {
          nextStoredPath = undefined;
        }
        merged.push({ ...item, storedPath: nextStoredPath });
        changed = true;
      }
      cleanupDirs.push(legacyDir);
    }

    if (!changed && !cleanupDirs.length) return;
    if (changed) {
      merged.sort((a, b) => b.createdAt - a.createdAt);
      // Keep pinned artifacts first when near MAX_TOTAL so legacy pinned items are never evicted by unpinned ones.
      const pinned = merged.filter((item) => item.pinned);
      const unpinned = merged.filter((item) => !item.pinned);
      const { kept, evicted } = this.#applyRetention([...pinned, ...unpinned]);
      kept.sort((a, b) => b.createdAt - a.createdAt);
      this.#write(workspaceId, kept);
      for (const old of evicted) {
        const abs = this.#resolveStoredPath(workspaceId, old.storedPath);
        if (abs && inside(this.directory, abs)) {
          try { rmSync(dirname(abs), { recursive: true, force: true }); } catch { /* Best effort */ }
        }
      }
    }
    for (const dir of cleanupDirs) {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* Best effort */ }
    }
  }

  #hydrate(workspaceId: string, workspaceRoot: string, item: RememberedArtifact): RememberedArtifact {
    const absStored = this.#resolveStoredPath(workspaceId, item.storedPath);
    let exists = false;
    if (absStored) {
      try { exists = statSync(absStored).isFile(); } catch { exists = false; }
    }
    if (!exists) {
      try {
        const abs = resolveWithin(workspaceRoot, item.sourcePath);
        const st = lstatSync(abs);
        exists = st.isFile() || st.isDirectory();
      } catch { exists = false; }
    }
    return { ...item, storedPath: absStored, exists };
  }

  list(workspaceId: string, workspaceRoot: string, legacyIds?: readonly string[]): RememberedArtifact[] {
    this.#ensureMigrated(workspaceId, legacyIds);
    return this.#read(workspaceId).map((item) => this.#hydrate(workspaceId, workspaceRoot, item));
  }

  record(workspaceId: string, workspaceRoot: string, inputs: ArtifactRecordInput[], legacyIds?: readonly string[]): RememberedArtifact[] {
    if (!inputs.length) return [];
    this.#ensureMigrated(workspaceId, legacyIds);
    const existing = this.#read(workspaceId);
    const created: RememberedArtifact[] = [];
    const now = Date.now();

    for (const input of inputs) {
      let abs: string;
      let st;
      try {
        abs = resolveWithin(workspaceRoot, input.sourcePath);
        st = lstatSync(abs);
        if (!st.isFile() && !st.isDirectory()) continue;
      } catch {
        continue;
      }
      const id = randomUUID().replaceAll("-", "").slice(0, 16);
      const name = input.name || basename(input.sourcePath);
      let storedPath: string | undefined;
      let sha256: string | undefined;
      const sizeBytes = st.isFile() ? st.size : undefined;

      if (input.archive && st.isFile() && st.size > 0 && st.size <= MAX_ARCHIVE_BYTES) {
        try {
          const safeName = sanitizeFileName(name);
          const relDest = join("files", id, safeName);
          const destDir = join(this.#filesDir(workspaceId), id);
          mkdirSync(destDir, { recursive: true, mode: 0o700 });
          const dest = join(destDir, safeName);
          copyFileSync(abs, dest);
          storedPath = relDest;
          sha256 = hashSmallFile(dest, st.size);
        } catch {
          storedPath = undefined;
        }
      } else if (st.isFile()) {
        sha256 = hashSmallFile(abs, st.size);
      }

      const item: RememberedArtifact = {
        id,
        runId: input.runId,
        runSequence: input.runSequence,
        adapter: input.adapter,
        project: input.project,
        targetName: input.targetName,
        module: input.module,
        variant: input.variant,
        applicationId: input.applicationId,
        launcherActivity: input.launcherActivity,
        versionName: input.versionName,
        versionCode: input.versionCode,
        kind: input.kind,
        name,
        sourcePath: input.sourcePath,
        storedPath,
        sizeBytes,
        sha256,
        createdAt: now,
        pinned: false,
        note: input.note,
        exists: true,
      };
      created.push(item);
    }

    if (!created.length) return [];

    const combined = [...created, ...existing];
    const { kept, evicted } = this.#applyRetention(combined);

    this.#write(workspaceId, kept);
    for (const old of evicted) {
      const abs = this.#resolveStoredPath(workspaceId, old.storedPath);
      if (abs && inside(this.directory, abs)) {
        try { rmSync(dirname(abs), { recursive: true, force: true }); } catch { /* Best effort */ }
      }
    }
    return created.map((item) => this.#hydrate(workspaceId, workspaceRoot, item));
  }

  update(workspaceId: string, workspaceRoot: string, id: string, patch: { pinned?: boolean; note?: string }, legacyIds?: readonly string[]): RememberedArtifact[] {
    this.#ensureMigrated(workspaceId, legacyIds);
    const items = this.#read(workspaceId);
    const index = items.findIndex((item) => item.id === id);
    if (index < 0) throw new Error("找不到指定的构建产物记录");
    const current = items[index]!;
    items[index] = {
      ...current,
      pinned: patch.pinned !== undefined ? patch.pinned : current.pinned,
      note: patch.note !== undefined ? (patch.note.trim() || undefined) : current.note,
    };
    this.#write(workspaceId, items);
    return items.map((item) => this.#hydrate(workspaceId, workspaceRoot, item));
  }

  remove(workspaceId: string, workspaceRoot: string, id: string, legacyIds?: readonly string[]): RememberedArtifact[] {
    this.#ensureMigrated(workspaceId, legacyIds);
    const items = this.#read(workspaceId);
    const target = items.find((item) => item.id === id);
    if (!target) throw new Error("找不到指定的构建产物记录");
    const next = items.filter((item) => item.id !== id);
    this.#write(workspaceId, next);
    const abs = this.#resolveStoredPath(workspaceId, target.storedPath);
    if (abs && inside(this.directory, abs)) {
      try { rmSync(dirname(abs), { recursive: true, force: true }); } catch { /* Best effort */ }
    }
    return next.map((item) => this.#hydrate(workspaceId, workspaceRoot, item));
  }

  resolveItem(workspaceId: string, workspaceRoot: string, id: string, legacyIds?: readonly string[]): { item: RememberedArtifact; absolutePath: string } {
    this.#ensureMigrated(workspaceId, legacyIds);
    const items = this.#read(workspaceId);
    const item = items.find((row) => row.id === id);
    if (!item) throw new Error("找不到指定的构建产物记录");
    const absStored = this.#resolveStoredPath(workspaceId, item.storedPath);
    if (absStored && existsSync(absStored)) {
      return { item: { ...item, storedPath: absStored, exists: true }, absolutePath: absStored };
    }
    const workspacePath = resolveWithin(workspaceRoot, item.sourcePath);
    if (existsSync(workspacePath)) {
      return { item: { ...item, storedPath: absStored, exists: true }, absolutePath: workspacePath };
    }
    throw new Error("产物文件已不存在，请重新构建");
  }

  reveal(workspaceId: string, workspaceRoot: string, id: string, legacyIds?: readonly string[]): { revealed: boolean; path: string } {
    const { absolutePath } = this.resolveItem(workspaceId, workspaceRoot, id, legacyIds);
    if (process.platform === "darwin") {
      const child = spawn("open", ["-R", absolutePath], { detached: true, shell: false, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
      return { revealed: true, path: absolutePath };
    }
    if (process.platform === "linux") {
      const dir = statSync(absolutePath).isDirectory() ? absolutePath : dirname(absolutePath);
      const child = spawn("xdg-open", [dir], { detached: true, shell: false, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
      return { revealed: true, path: absolutePath };
    }
    return { revealed: false, path: absolutePath };
  }
}
