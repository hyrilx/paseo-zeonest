import crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { chmod, lstat, mkdir, open, rename, unlink, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  HttpProtocolSchema,
  normalizeHttpOrigin,
  type HttpProtocol,
} from "../shared/settings";

const SECRET_FILENAME = "secrets.json";
const MAX_SECRET_BYTES = 64 * 1024;

const StoredSecretSchema = z.object({
  version: z.literal(1),
  apiKey: z.string().min(1).max(1000),
  boundProtocol: HttpProtocolSchema,
  boundOrigin: z.string().min(1).max(300),
});

type StoredSecret = z.infer<typeof StoredSecretSchema>;

export interface SecretStatusView {
  hasApiKey: boolean;
  maskedPreview: string | null;
  boundProtocol: HttpProtocol | null;
  boundOrigin: string | null;
  originMismatch: boolean;
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 6) return "••••••";
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

export function scrubSecret(message: string, knownSecret?: string | null): string {
  let out = message;
  if (knownSecret && knownSecret.length >= 4) {
    out = out.split(knownSecret).join("[REDACTED]");
  }
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._\-~+/=]{8,}/gi, "$1[REDACTED]");
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{8,}|x-api-key:\s*[^\s,;]+)/gi, "[REDACTED]");
  return out;
}

async function ensureSecureDir(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true, mode: 0o700 });
  const info = await lstat(dirPath);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error("Cockpit secret directory is not a regular directory");
  }
  await chmod(dirPath, 0o700).catch(() => {});
}

export class CockpitSecretStore {
  private readonly dirPath: string;
  private readonly filePath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(dirPath: string) {
    this.dirPath = dirPath;
    this.filePath = path.join(dirPath, SECRET_FILENAME);
  }

  private async readStored(): Promise<StoredSecret | null> {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
    let handle: FileHandle | undefined;
    try {
      handle = await open(this.filePath, flags);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") return null;
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_SECRET_BYTES) return null;
      const buf = Buffer.alloc(info.size);
      if (info.size > 0) {
        await handle.read(buf, 0, info.size, 0);
      }
      const parsed = StoredSecretSchema.safeParse(JSON.parse(buf.toString("utf8")));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    } finally {
      await handle.close().catch(() => {});
    }
  }

  private async writeStored(record: StoredSecret | null): Promise<void> {
    if (!record) {
      await unlink(this.filePath).catch((err: NodeJS.ErrnoException) => {
        if (err?.code !== "ENOENT") throw err;
      });
      return;
    }
    await ensureSecureDir(this.dirPath);
    const tmpPath = path.join(this.dirPath, `.secrets-${crypto.randomUUID()}.tmp`);
    const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL;
    let handle: FileHandle | undefined;
    try {
      handle = await open(tmpPath, flags, 0o600);
      await handle.writeFile(Buffer.from(JSON.stringify(record), "utf8"));
      await handle.sync();
    } catch (error) {
      await handle?.close().catch(() => {});
      await unlink(tmpPath).catch(() => {});
      throw error;
    }
    await handle.close();
    try {
      await rename(tmpPath, this.filePath);
    } catch (error) {
      await unlink(tmpPath).catch(() => {});
      throw error;
    }
  }

  private buildStatus(
    stored: StoredSecret | null,
    target?: { httpProtocol?: HttpProtocol; httpBaseUrl?: string },
  ): SecretStatusView {
    if (!stored) {
      return {
        hasApiKey: false,
        maskedPreview: null,
        boundProtocol: null,
        boundOrigin: null,
        originMismatch: false,
      };
    }
    const targetOrigin = target?.httpBaseUrl ? normalizeHttpOrigin(target.httpBaseUrl) : null;
    const protocolMismatch = Boolean(target?.httpProtocol && target.httpProtocol !== stored.boundProtocol);
    const originMismatch = Boolean(
      protocolMismatch || (targetOrigin && targetOrigin !== stored.boundOrigin),
    );
    return {
      hasApiKey: true,
      maskedPreview: maskApiKey(stored.apiKey),
      boundProtocol: stored.boundProtocol,
      boundOrigin: stored.boundOrigin,
      originMismatch,
    };
  }

  async getStatus(target?: { httpProtocol?: HttpProtocol; httpBaseUrl?: string }): Promise<SecretStatusView> {
    const stored = await this.readStored();
    return this.buildStatus(stored, target);
  }

  save(input: {
    apiKey: string | null;
    httpProtocol: HttpProtocol;
    httpBaseUrl: string;
    confirmRebind?: boolean;
  }): Promise<SecretStatusView> {
    const task = async (): Promise<SecretStatusView> => {
      const origin = normalizeHttpOrigin(input.httpBaseUrl);
      if (input.apiKey === null && !input.confirmRebind) {
        await this.writeStored(null);
        return this.buildStatus(null);
      }
      if (!origin) {
        throw new Error("HTTP Base URL 必须是有效的 http:// 或 https:// 地址。");
      }
      if (input.confirmRebind && input.apiKey === null) {
        const existing = await this.readStored();
        if (!existing) {
          throw new Error("当前没有已保存的 API Key 可重新绑定。");
        }
        const updated: StoredSecret = {
          version: 1,
          apiKey: existing.apiKey,
          boundProtocol: input.httpProtocol,
          boundOrigin: origin,
        };
        await this.writeStored(updated);
        return this.buildStatus(updated, {
          httpProtocol: input.httpProtocol,
          httpBaseUrl: input.httpBaseUrl,
        });
      }
      const trimmedKey = (input.apiKey ?? "").trim();
      if (!trimmedKey) {
        await this.writeStored(null);
        return this.buildStatus(null);
      }
      const next: StoredSecret = {
        version: 1,
        apiKey: trimmedKey,
        boundProtocol: input.httpProtocol,
        boundOrigin: origin,
      };
      await this.writeStored(next);
      return this.buildStatus(next, {
        httpProtocol: input.httpProtocol,
        httpBaseUrl: input.httpBaseUrl,
      });
    };

    const queued = this.writeQueue.then(task, task);
    this.writeQueue = queued.then(() => undefined, () => undefined);
    return queued;
  }

  async resolveForEndpoint(input: {
    httpProtocol: HttpProtocol;
    httpBaseUrl: string;
    draftApiKey?: string;
    draftApiKeyProtocol?: HttpProtocol;
    draftApiKeyOrigin?: string;
  }): Promise<string | null> {
    const origin = normalizeHttpOrigin(input.httpBaseUrl);
    if (!origin) {
      throw new Error("HTTP Base URL 无效，仅允许 http:// 或 https://。");
    }
    const draft = input.draftApiKey?.trim();
    if (draft) {
      // Draft API keys MUST also match their bound protocol & origin (P0-4)
      if (
        (input.draftApiKeyProtocol && input.draftApiKeyProtocol !== input.httpProtocol) ||
        (input.draftApiKeyOrigin && input.draftApiKeyOrigin.toLowerCase() !== origin)
      ) {
        throw new Error(
          `草稿 API Key 绑定在 ${input.draftApiKeyProtocol ?? input.httpProtocol} / ${input.draftApiKeyOrigin ?? ""}，与当前目标端点 ${input.httpProtocol} / ${origin} 不匹配。请重新输入或确认绑定。`,
        );
      }
      return draft;
    }

    const stored = await this.readStored();
    if (!stored) return null;
    if (stored.boundProtocol !== input.httpProtocol || stored.boundOrigin !== origin) {
      throw new Error(
        `已保存的 API Key 绑定在 ${stored.boundProtocol} / ${stored.boundOrigin}，与当前目标端点 ${input.httpProtocol} / ${origin} 不匹配。请先在配置页重新确认绑定或保存新密钥。`,
      );
    }
    return stored.apiKey;
  }
}
