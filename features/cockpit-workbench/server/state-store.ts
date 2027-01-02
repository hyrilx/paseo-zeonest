import crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { chmod, lstat, mkdir, open, rename, unlink, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { CockpitPersistedStateSchema, type CockpitPersistedState } from "../shared/contracts";
import {
  MAX_STATE_READ_BYTES,
  MAX_STATE_WRITE_BYTES,
  createEmptyPersistedState,
  fitStateToByteBudget,
} from "../shared/summary";

const STATE_FILENAME = "state.json";

export interface StateStoreOptions {
  maxReadBytes?: number;
  maxWriteBytes?: number;
}

async function ensureSecureDir(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true, mode: 0o700 });
  const info = await lstat(dirPath);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error("Cockpit state directory is not a regular directory");
  }
  await chmod(dirPath, 0o700).catch(() => {});
}

export class CockpitStateStore {
  private readonly dirPath: string;
  private readonly filePath: string;
  private readonly maxReadBytes: number;
  private readonly maxWriteBytes: number;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(dirPath: string, options?: StateStoreOptions) {
    this.dirPath = dirPath;
    this.filePath = path.join(dirPath, STATE_FILENAME);
    this.maxReadBytes = options?.maxReadBytes ?? MAX_STATE_READ_BYTES;
    this.maxWriteBytes = Math.min(
      options?.maxWriteBytes ?? MAX_STATE_WRITE_BYTES,
      this.maxReadBytes - 1024,
    );
  }

  /** Strict read used in tests & load() — refuses symlinks and oversized files. */
  async loadStrictForTest(): Promise<CockpitPersistedState> {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
    let handle: FileHandle | undefined;
    try {
      handle = await open(this.filePath, flags);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") return createEmptyPersistedState();
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile()) {
        throw new Error("Cockpit state file is not a regular file");
      }
      if (info.size > this.maxReadBytes) {
        throw new Error(`Cockpit state file exceeds ${this.maxReadBytes} bytes`);
      }
      const buf = Buffer.alloc(info.size);
      if (info.size > 0) {
        await handle.read(buf, 0, info.size, 0);
      }
      const parsedJson = JSON.parse(buf.toString("utf8")) as unknown;
      return CockpitPersistedStateSchema.parse(parsedJson);
    } finally {
      await handle.close().catch(() => {});
    }
  }

  /** Fault-tolerant load: missing or corrupted files safely fall back to empty state. */
  async load(): Promise<CockpitPersistedState> {
    try {
      return await this.loadStrictForTest();
    } catch {
      return createEmptyPersistedState();
    }
  }

  save(state: CockpitPersistedState, shouldCommit?: () => boolean): Promise<void> {
    const run = async () => {
      if (shouldCommit && !shouldCommit()) return;
      await ensureSecureDir(this.dirPath);
      const fitted = fitStateToByteBudget(state, this.maxWriteBytes);
      const serialized = JSON.stringify(fitted);
      const payload = Buffer.from(serialized, "utf8");
      if (payload.byteLength > this.maxWriteBytes) {
        throw new Error("Cockpit state exceeds write byte budget after compaction");
      }

      const tmpName = `.state-${crypto.randomUUID()}.tmp`;
      const tmpPath = path.join(this.dirPath, tmpName);
      const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL;
      let handle: FileHandle | undefined;
      try {
        handle = await open(tmpPath, flags, 0o600);
        await handle.writeFile(payload);
        await handle.sync();
      } catch (error) {
        await handle?.close().catch(() => {});
        await unlink(tmpPath).catch(() => {});
        throw error;
      }
      await handle.close();

      if (shouldCommit && !shouldCommit()) {
        await unlink(tmpPath).catch(() => {});
        return;
      }
      try {
        await rename(tmpPath, this.filePath);
      } catch (error) {
        await unlink(tmpPath).catch(() => {});
        throw error;
      }
    };

    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.catch(() => {});
    return next;
  }

  async drain(): Promise<void> {
    await this.writeQueue.catch(() => {});
  }
}
