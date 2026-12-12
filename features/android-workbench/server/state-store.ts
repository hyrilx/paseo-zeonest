import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_WORKBENCH_STATE,
  workbenchStateSchema,
  type WorkbenchState,
} from "../shared/contracts";

const MAX_STATE_BYTES = 256 * 1024;

export interface WorkbenchStatePatch {
  lastDeviceSerial?: string | null;
  logcatStyle?: WorkbenchState["logcatStyle"];
  logcatPresets?: WorkbenchState["logcatPresets"];
  explorerShowHidden?: boolean;
  explorerBookmarks?: string[];
  mirrorDocked?: boolean;
}

export function resolveStateFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const baseHome = env.PASEO_HOME?.trim() || join(env.HOME || homedir(), ".paseo");
  return join(baseHome, "zeonest", "android-workbench", "state.json");
}

async function readNoFollowJson(filePath: string): Promise<unknown | undefined> {
  let handle;
  try {
    handle = await open(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    const st = await handle.stat();
    if (!st.isFile() || st.size > MAX_STATE_BYTES) return undefined;
    const raw = await handle.readFile("utf8");
    return JSON.parse(raw);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ELOOP") return undefined;
    return undefined;
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // ignore
      }
    }
  }
}

async function assertNotSymlink(target: string): Promise<void> {
  try {
    const st = await lstat(target);
    if (st.isSymbolicLink()) {
      throw new Error(`拒绝访问符号链接状态路径：${target}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return;
    throw err;
  }
}

export class WorkbenchStateStore {
  readonly filePath: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(filePath?: string, env: NodeJS.ProcessEnv = process.env) {
    this.filePath = filePath ?? resolveStateFilePath(env);
  }

  async read(): Promise<WorkbenchState> {
    const parsed = await readNoFollowJson(this.filePath);
    if (!parsed) return { ...DEFAULT_WORKBENCH_STATE };
    const result = workbenchStateSchema.safeParse(parsed);
    return result.success ? result.data : { ...DEFAULT_WORKBENCH_STATE };
  }

  async update(patch: WorkbenchStatePatch): Promise<WorkbenchState> {
    let updated: WorkbenchState = { ...DEFAULT_WORKBENCH_STATE };
    const next = this.writeChain.then(async () => {
      const current = await this.read();
      const merged: WorkbenchState = {
        ...current,
        lastDeviceSerial:
          patch.lastDeviceSerial === null
            ? undefined
            : patch.lastDeviceSerial !== undefined
              ? patch.lastDeviceSerial
              : current.lastDeviceSerial,
        logcatStyle: patch.logcatStyle ?? current.logcatStyle,
        logcatPresets: patch.logcatPresets ?? current.logcatPresets,
        explorerShowHidden: patch.explorerShowHidden ?? current.explorerShowHidden,
        explorerBookmarks: patch.explorerBookmarks ?? current.explorerBookmarks,
        mirrorDocked: patch.mirrorDocked ?? current.mirrorDocked,
      };
      const validated = workbenchStateSchema.parse(merged);
      await this.writeAtomic(validated);
      updated = validated;
    });
    this.writeChain = next.catch(() => {});
    await next;
    return updated;
  }

  private async writeAtomic(state: WorkbenchState): Promise<void> {
    const dir = dirname(this.filePath);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await assertNotSymlink(dir);
    await assertNotSymlink(this.filePath);

    const tmpPath = join(dir, `.state-${process.pid}-${randomUUID()}.tmp`);
    const payload = `${JSON.stringify(state, null, 2)}\n`;
    try {
      await writeFile(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
      await rename(tmpPath, this.filePath);
    } catch (err) {
      try {
        await unlink(tmpPath);
      } catch {
        // ignore
      }
      throw err;
    }
  }
}
