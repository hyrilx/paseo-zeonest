import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { PROBE_TARGET_LIMIT } from "../shared/contracts";
import { digest, readBounded } from "./paths";

const MAX_SCOPES = 16;
const MAX_BYTES = 4 * 1024 * 1024;
const hash = z.string().regex(/^[\da-f]{64}$/u);

const entrySchema = z.object({
  stamp: hash,
  context: hash,
  tool: hash,
  filter: hash.optional(),
  names: z.array(z.string().min(1).max(192)).max(PROBE_TARGET_LIMIT),
  limited: z.boolean(),
  syncedAt: z.number().optional(),
});

const documentV3 = z.object({
  version: z.literal(3),
  results: z.array(entrySchema).max(MAX_SCOPES),
});

type CacheEntry = z.infer<typeof entrySchema>;

export type GradleScope = { directory: string; stamp: string; owner: string; legacyOwners?: readonly string[] };
export type NativeResult = {
  context: string;
  tool: string;
  filter?: string;
  options?: string[];
  names: string[];
  limited?: boolean;
  syncedAt?: number;
  stale?: boolean;
};

/**
 * Persistent Gradle/Android Sync Cache (v3).
 *
 * Unlike the earlier volatile one-use cache that threw away sync results on
 * every real-world Gradle project (settings.gradle.kts, libs.versions.toml,
 * gradlew, includeBuild), v3 persists workspace-scoped sync results reliably
 * to disk and preserves them across builds and restarts.
 *
 * When build files change (stamp mismatch), workspace-owned entries remain
 * usable with `stale: true` so the user is notified to re-Sync without losing
 * their working targets. Shared cross-workspace entries only apply to
 * clean/verified deterministic builds and never leak raw -P/-D options.
 */
export class GradleCache {
  readonly #migrated = new Set<string>();

  constructor(private readonly directory: string) {}

  #sharedFile(project: string) {
    return join(this.directory, `shared-${digest(project)}.json`);
  }

  #ownerFileFor(owner: string, directory: string) {
    return join(this.directory, `ws-${digest(JSON.stringify([owner, directory]))}.json`);
  }

  #ownerFile(scope: GradleScope) {
    return this.#ownerFileFor(scope.owner, scope.directory);
  }

  #ensureMigrated(scope: GradleScope) {
    if (!scope.legacyOwners?.length) return;
    const targetFile = this.#ownerFile(scope);
    let current: CacheEntry[] | undefined;
    let changed = false;
    const toRemove: string[] = [];

    for (const legacyOwner of scope.legacyOwners) {
      if (!legacyOwner || legacyOwner === scope.owner) continue;
      const migrationKey = `${scope.owner}\0${scope.directory}\0${legacyOwner}`;
      if (this.#migrated.has(migrationKey)) continue;
      this.#migrated.add(migrationKey);
      const legacyFile = this.#ownerFileFor(legacyOwner, scope.directory);
      if (legacyFile === targetFile || !existsSync(legacyFile)) continue;
      const legacyEntries = this.#readFile(legacyFile);
      if (!legacyEntries.length) continue;
      current ??= this.#readFile(targetFile);
      const seen = new Set(current.map((e) => JSON.stringify([e.stamp, e.context, e.filter ?? ""])));
      for (const entry of legacyEntries) {
        const key = JSON.stringify([entry.stamp, entry.context, entry.filter ?? ""]);
        if (!seen.has(key)) {
          seen.add(key);
          current.push(entry);
          changed = true;
        }
      }
      toRemove.push(legacyFile);
    }

    if (changed && current) {
      this.#writeFile(targetFile, current);
    }
    for (const file of toRemove) {
      try { rmSync(file, { force: true }); } catch { /* Best effort */ }
    }
  }

  #readFile(file: string): CacheEntry[] {
    try {
      const parsed = documentV3.parse(JSON.parse(readBounded(file, MAX_BYTES)));
      return parsed.results;
    } catch {
      return [];
    }
  }

  #writeFile(file: string, results: CacheEntry[]) {
    const trimmed = results.slice(0, MAX_SCOPES);
    let json = JSON.stringify({ version: 3, results: trimmed });
    while (Buffer.byteLength(json) > MAX_BYTES && trimmed.length > 1) {
      trimmed.pop();
      json = JSON.stringify({ version: 3, results: trimmed });
    }
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, json, { flag: "wx", mode: 0o600 });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  }

  read(scope: GradleScope, tools: ReadonlySet<string>): NativeResult[] {
    this.#ensureMigrated(scope);
    const out: NativeResult[] = [];
    const seen = new Set<string>();
    const add = (entry: CacheEntry, stale: boolean) => {
      const dedup = JSON.stringify([entry.context, entry.filter ?? ""]);
      if (seen.has(dedup)) return;
      seen.add(dedup);
      out.push({
        context: entry.context,
        tool: entry.tool,
        filter: entry.filter,
        names: entry.names,
        limited: entry.limited,
        syncedAt: entry.syncedAt,
        stale,
      });
    };

    // 1. Workspace-owned persistent sync results (fresh first, then stale fallback so builds stay usable!)
    const owned = this.#readFile(this.#ownerFile(scope));
    for (const entry of owned) {
      if (entry.stamp === scope.stamp && tools.has(entry.tool)) add(entry, false);
    }
    // 2. Shared canonical project results (only when exact stamp + tool match)
    const shared = this.#readFile(this.#sharedFile(scope.directory));
    for (const entry of shared) {
      if (entry.stamp === scope.stamp && tools.has(entry.tool)) add(entry, false);
    }
    // 3. Stale workspace-owned fallback: if build files or tool metadata changed, keep last sync visible with stale=true
    if (!out.length && owned.length) {
      for (const entry of owned) add(entry, true);
    }
    return out;
  }

  publish(
    scope: GradleScope,
    found: Omit<CacheEntry, "stamp" | "filter" | "syncedAt"> & { filter?: string },
    shareAcrossWorkspaces: boolean,
  ) {
    const value = entrySchema.parse({
      ...found,
      filter: found.filter ? digest(found.filter) : undefined,
      stamp: scope.stamp,
      syncedAt: Date.now(),
    });
    const merge = (existing: CacheEntry[]) => [
      value,
      ...existing.filter((old) => old.stamp === scope.stamp && (old.context !== value.context || old.filter !== value.filter)),
    ];

    // Always persist to the workspace-owned cache so complex Gradle/Android projects survive restarts & multiple builds!
    this.#ensureMigrated(scope);
    const ownerFile = this.#ownerFile(scope);
    this.#writeFile(ownerFile, merge(this.#readFile(ownerFile)));

    // Also persist to cross-workspace shared cache when deterministic & clean
    if (shareAcrossWorkspaces) {
      const sharedFile = this.#sharedFile(scope.directory);
      this.#writeFile(sharedFile, merge(this.#readFile(sharedFile)));
    }
  }
}
