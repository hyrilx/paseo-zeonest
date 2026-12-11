import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export interface SecretStatus {
  hasApiKey: boolean;
  maskedKey: string | null;
}

export interface SecretStore {
  readonly filePath: string;
  readApiKey(): Promise<string | null>;
  saveApiKey(apiKey: string): Promise<SecretStatus>;
  getStatus(): Promise<SecretStatus>;
}

const writeQueues = new Map<string, Promise<unknown>>();

export function resolvePaseoHome(env: NodeJS.ProcessEnv = process.env): string {
  const userHome = homedir();
  const rawHome = env.PASEO_HOME ?? "~/.paseo";
  if (rawHome === "~") return userHome;
  if (rawHome.startsWith("~/")) return path.resolve(path.join(userHome, rawHome.slice(2)));
  return path.resolve(rawHome);
}

export function defaultSecretFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolvePaseoHome(env), "zeonest", "tab-auto-naming", "secrets.json");
}

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 6) return "••••••";
  if (trimmed.length <= 10) return `${trimmed.slice(0, 2)}••••${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function scrubSecret(message: string, secret: string | null | undefined): string {
  const trimmed = secret?.trim() ?? "";
  if (trimmed.length < 4) return message;
  return message.split(trimmed).join("[REDACTED]");
}

function enqueueWrite<T>(filePath: string, task: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(filePath) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  const tracked = next.finally(() => {
    if (writeQueues.get(filePath) === tracked) {
      writeQueues.delete(filePath);
    }
  });
  writeQueues.set(filePath, tracked);
  return next;
}

export function createSecretStore(options: { filePath?: string } = {}): SecretStore {
  const filePath = options.filePath ?? defaultSecretFilePath();

  async function readApiKey(): Promise<string | null> {
    try {
      const content = await readFile(filePath, "utf8");
      const parsed: unknown = JSON.parse(content);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const key = (parsed as { httpApiKey?: unknown }).httpApiKey;
      if (typeof key !== "string") return null;
      const trimmed = key.trim();
      return trimmed.length > 0 ? trimmed : null;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        return null;
      }
      return null;
    }
  }

  async function saveApiKey(rawKey: string): Promise<SecretStatus> {
    const trimmed = rawKey.trim();
    return enqueueWrite(filePath, async () => {
      const dir = path.dirname(filePath);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700).catch(() => {});

      const tempFile = path.join(dir, `.secrets.${randomUUID()}.tmp`);
      const payload = JSON.stringify({
        version: 1,
        httpApiKey: trimmed,
        updatedAt: new Date().toISOString(),
      }, null, 2) + "\n";

      try {
        await writeFile(tempFile, payload, { encoding: "utf8", mode: 0o600 });
        await chmod(tempFile, 0o600).catch(() => {});
        await rename(tempFile, filePath);
      } catch (error) {
        await unlink(tempFile).catch(() => {});
        throw error;
      }

      return trimmed
        ? { hasApiKey: true, maskedKey: maskSecret(trimmed) }
        : { hasApiKey: false, maskedKey: null };
    });
  }

  async function getStatus(): Promise<SecretStatus> {
    const key = await readApiKey();
    return key
      ? { hasApiKey: true, maskedKey: maskSecret(key) }
      : { hasApiKey: false, maskedKey: null };
  }

  return {
    filePath,
    readApiKey,
    saveApiKey,
    getStatus,
  };
}
