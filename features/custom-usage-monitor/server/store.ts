import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import {
  MAX_STRATEGIES,
  slugifyStrategyId,
  strategyStoreSchema,
  type ExportedStrategy,
  type StrategyWriteInput,
  type UsageStrategy,
} from "../shared/schema";

const writeQueues = new Map<string, Promise<unknown>>();

export function strategyStoreDirectory(): string {
  let home = process.env.PASEO_HOME ?? "~/.paseo";
  if (home === "~") home = homedir();
  else if (home.startsWith("~/")) home = join(homedir(), home.slice(2));
  return join(resolve(home), "zeonest", "custom-usage-monitor");
}

export function strategyStoreFilePath(directory = strategyStoreDirectory()): string {
  return join(directory, "strategies.json");
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";
}

function parseStoreContent(raw: string): UsageStrategy[] {
  const parsedJson = JSON.parse(raw);
  const parsed = strategyStoreSchema.parse(parsedJson);
  const seen = new Set<string>();
  const unique: UsageStrategy[] = [];
  for (const item of parsed.strategies) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    unique.push(item);
  }
  return unique;
}

export function readStrategiesSync(filePath = strategyStoreFilePath()): UsageStrategy[] {
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, "utf8");
    return parseStoreContent(raw);
  } catch (error) {
    console.error("[zeonest/custom-usage-monitor] Failed to read strategies synchronously", error);
    return [];
  }
}

export class StrategyStore {
  readonly filePath: string;

  constructor(directory = strategyStoreDirectory()) {
    this.filePath = strategyStoreFilePath(directory);
  }

  private async enqueue<T>(task: () => Promise<T>): Promise<T> {
    const prev = writeQueues.get(this.filePath) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    writeQueues.set(this.filePath, next);
    try {
      return await next;
    } finally {
      if (writeQueues.get(this.filePath) === next) {
        writeQueues.delete(this.filePath);
      }
    }
  }

  async list(): Promise<UsageStrategy[]> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      return parseStoreContent(raw);
    } catch (error) {
      if (isEnoent(error)) return [];
      throw new Error(
        `策略配置文件读取失败（${this.filePath}）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async get(id: string): Promise<UsageStrategy | null> {
    const strategies = await this.list();
    return strategies.find((item) => item.id === id) ?? null;
  }

  private async writeAll(strategies: UsageStrategy[]): Promise<void> {
    const dir = dirname(this.filePath);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700).catch(() => undefined);
    const payload = JSON.stringify({ version: 1, strategies }, null, 2) + "\n";
    const tempPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, payload, { encoding: "utf8", mode: 0o600 });
      await chmod(tempPath, 0o600).catch(() => undefined);
      await rename(tempPath, this.filePath);
    } catch (error) {
      await unlink(tempPath).catch(() => undefined);
      throw error;
    }
  }

  async save(input: StrategyWriteInput, previousId?: string): Promise<UsageStrategy[]> {
    return this.enqueue(async () => {
      const strategies = await this.list();
      const targetKey = previousId ?? input.id;
      const existingIndex = strategies.findIndex((item) => item.id === targetKey);
      const existing = existingIndex >= 0 ? strategies[existingIndex] : undefined;

      const collision = strategies.find(
        (item, index) => item.id === input.id && index !== existingIndex,
      );
      if (collision) {
        throw new Error(`策略 ID「${input.id}」已被「${collision.name}」占用，请更换其他 ID。`);
      }

      if (!existing && strategies.length >= MAX_STRATEGIES) {
        throw new Error(`最多支持保存 ${MAX_STRATEGIES} 条用量监控策略。`);
      }

      const apiKey =
        input.keepExistingKey && existing && !input.request.apiKey
          ? existing.request.apiKey
          : input.request.apiKey;

      const { keepExistingKey: _ignore, ...rest } = input;
      const record: UsageStrategy = {
        ...rest,
        request: {
          ...rest.request,
          apiKey,
        },
        updatedAt: Date.now(),
      };

      const next = [...strategies];
      if (existingIndex >= 0) {
        next[existingIndex] = record;
      } else {
        next.push(record);
      }
      await this.writeAll(next);
      return next;
    });
  }

  async delete(id: string): Promise<UsageStrategy[]> {
    return this.enqueue(async () => {
      const strategies = await this.list();
      const next = strategies.filter((item) => item.id !== id);
      if (next.length !== strategies.length) {
        await this.writeAll(next);
      }
      return next;
    });
  }

  async toggle(id: string, enabled: boolean): Promise<UsageStrategy[]> {
    return this.enqueue(async () => {
      const strategies = await this.list();
      const index = strategies.findIndex((item) => item.id === id);
      if (index < 0) throw new Error(`未找到策略「${id}」。`);
      const next = [...strategies];
      next[index] = { ...next[index]!, enabled, updatedAt: Date.now() };
      await this.writeAll(next);
      return next;
    });
  }

  async reorder(ids: readonly string[]): Promise<UsageStrategy[]> {
    return this.enqueue(async () => {
      const strategies = await this.list();
      const byId = new Map(strategies.map((item) => [item.id, item]));
      const ordered: UsageStrategy[] = [];
      const seen = new Set<string>();
      for (const id of ids) {
        const found = byId.get(id);
        if (found && !seen.has(id)) {
          ordered.push(found);
          seen.add(id);
        }
      }
      for (const item of strategies) {
        if (!seen.has(item.id)) ordered.push(item);
      }
      await this.writeAll(ordered);
      return ordered;
    });
  }

  async importTemplates(
    templates: readonly ExportedStrategy[],
  ): Promise<{ strategies: UsageStrategy[]; importedCount: number }> {
    return this.enqueue(async () => {
      const strategies = await this.list();
      const existingIds = strategies.map((item) => item.id);
      const next = [...strategies];
      let importedCount = 0;

      for (const tpl of templates) {
        if (next.length >= MAX_STRATEGIES) break;
        const id = existingIds.includes(tpl.id) ? slugifyStrategyId(tpl.id, existingIds) : tpl.id;
        existingIds.push(id);
        next.push({
          ...tpl,
          id,
          request: {
            ...tpl.request,
            apiKey: "",
          },
          updatedAt: Date.now(),
        });
        importedCount += 1;
      }

      if (importedCount > 0) {
        await this.writeAll(next);
      }
      return { strategies: next, importedCount };
    });
  }
}
