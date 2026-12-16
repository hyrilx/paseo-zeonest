import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { PROBE_TARGET_LIMIT } from "../shared/contracts";
import type { NativeResult } from "./gradle-cache";
import { digest, readBounded } from "./paths";

const MAX_SCOPES = 16;
const MAX_BYTES = 1 * 1024 * 1024;
const hash = z.string().regex(/^[\da-f]{64}$/u);

const entrySchema = z.object({
  project: z.string().min(1).max(1024),
  stamp: hash,
  context: hash,
  tool: hash,
  options: z.array(z.string()).max(64).optional(),
  names: z.array(z.string().min(1).max(128)).max(PROBE_TARGET_LIMIT),
  limited: z.boolean(),
  syncedAt: z.number().optional(),
  session: z.string().optional(),
});

const documentV1 = z.object({
  version: z.literal(1),
  results: z.array(entrySchema).max(MAX_SCOPES),
});

type CacheEntry = z.infer<typeof entrySchema>;

export type XcodeScope = {
  owner: string;
  project: string;
  stamp: string;
  volatile?: boolean;
  legacyOwners?: readonly string[];
};

/**
 * Persistent Xcode Scheme Probe Cache (v1).
 *
 * Decouples probed Xcode schemes from the 40-entry build history ring buffer so
 * subsequent builds do not evict discovered schemes. Volatile projects remain
 * scoped to the active daemon session; declaration changes invalidate by stamp.
 */
export class XcodeCache {
  readonly #migrated = new Set<string>();

  constructor(private readonly directory: string) {}

  #ownerFile(owner: string) {
    return join(this.directory, `${digest(owner)}.json`);
  }

  #readFile(file: string): CacheEntry[] {
    try {
      const parsed = documentV1.parse(JSON.parse(readBounded(file, MAX_BYTES)));
      return parsed.results;
    } catch {
      return [];
    }
  }

  #writeFile(file: string, results: CacheEntry[]) {
    const trimmed = results.slice(0, MAX_SCOPES);
    let json = JSON.stringify({ version: 1, results: trimmed });
    while (Buffer.byteLength(json) > MAX_BYTES && trimmed.length > 1) {
      trimmed.pop();
      json = JSON.stringify({ version: 1, results: trimmed });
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

  #ensureMigrated(owner: string, legacyOwners?: readonly string[]) {
    if (!legacyOwners?.length) return;
    const targetFile = this.#ownerFile(owner);
    let current: CacheEntry[] | undefined;
    let changed = false;
    const toRemove: string[] = [];

    for (const legacyOwner of legacyOwners) {
      if (!legacyOwner || legacyOwner === owner) continue;
      const migrationKey = `${owner}\0${legacyOwner}`;
      if (this.#migrated.has(migrationKey)) continue;
      this.#migrated.add(migrationKey);
      const legacyFile = this.#ownerFile(legacyOwner);
      if (legacyFile === targetFile || !existsSync(legacyFile)) continue;
      const legacyEntries = this.#readFile(legacyFile);
      if (!legacyEntries.length) continue;
      current ??= this.#readFile(targetFile);
      const seen = new Set(current.map((e) => JSON.stringify([e.project, e.stamp, e.context])));
      for (const entry of legacyEntries) {
        const key = JSON.stringify([entry.project, entry.stamp, entry.context]);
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

  read(scope: XcodeScope, tools: ReadonlySet<string>, session: string): NativeResult[] {
    this.#ensureMigrated(scope.owner, scope.legacyOwners);
    const entries = this.#readFile(this.#ownerFile(scope.owner));
    const out: NativeResult[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      if (entry.project !== scope.project || entry.stamp !== scope.stamp || !tools.has(entry.tool)) continue;
      if (scope.volatile && entry.session !== session) continue;
      if (seen.has(entry.context)) continue;
      seen.add(entry.context);
      out.push({
        context: entry.context,
        tool: entry.tool,
        options: entry.options,
        names: entry.names,
        limited: entry.limited,
        syncedAt: entry.syncedAt,
        stale: false,
      });
    }
    return out;
  }

  publish(
    scope: XcodeScope,
    found: Omit<CacheEntry, "project" | "stamp" | "syncedAt" | "session">,
    session: string,
  ) {
    this.#ensureMigrated(scope.owner, scope.legacyOwners);
    const value = entrySchema.parse({
      ...found,
      project: scope.project,
      stamp: scope.stamp,
      syncedAt: Date.now(),
      session: scope.volatile ? session : undefined,
    });
    const file = this.#ownerFile(scope.owner);
    const existing = this.#readFile(file);
    const merged = [
      value,
      ...existing.filter((old) => old.project !== value.project || old.stamp !== value.stamp || old.context !== value.context),
    ];
    this.#writeFile(file, merged);
  }
}
