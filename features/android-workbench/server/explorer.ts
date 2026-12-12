import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join, posix as posixPath, resolve } from "node:path";
import {
  MAX_BROWSER_TRANSFER_BYTES,
  MAX_HEX_PREVIEW_BYTES,
  MAX_IMAGE_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
  type ExplorerEntry,
  type ExplorerListResult,
  type ExplorerPreviewResult,
  type HostBrowseEntry,
  type HostBrowseResult,
} from "../shared/contracts";
import {
  assertPosixHost,
  assertValidPackage,
  assertValidSerial,
  expandHomePath,
  posixSingleQuote,
  runBinaryCommand,
  runCommand,
} from "./tools";

const PROTECTED_DELETE_PATHS = new Set([
  "/",
  "/sdcard",
  "/storage",
  "/storage/emulated",
  "/storage/emulated/0",
  "/data",
  "/data/data",
  "/data/local",
  "/data/local/tmp",
  "/system",
  "/vendor",
  "/product",
  "/apex",
  "/proc",
  "/sys",
  "/dev",
  ".",
]);

const TEXT_EXTENSIONS = new Set([
  ".txt", ".log", ".json", ".xml", ".yaml", ".yml", ".toml", ".ini", ".conf", ".cfg",
  ".properties", ".gradle", ".kts", ".kt", ".java", ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs",
  ".html", ".htm", ".css", ".scss", ".md", ".markdown", ".csv", ".tsv", ".sh", ".bash", ".zsh",
  ".c", ".h", ".cpp", ".hpp", ".rs", ".py", ".rb", ".go", ".sql", ".env", ".gitignore", ".plist",
  ".pro", ".pbtxt", ".proto",
]);

const IMAGE_MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

export function normalizeRemotePath(raw: string, runAsPackage?: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /[\0\r\n]/u.test(trimmed)) {
    throw new Error("无效的设备路径。");
  }
  if (runAsPackage) {
    const normalized = posixPath.normalize(trimmed.replace(/^\/+/u, ""));
    if (!normalized || normalized === "." || normalized === "/") return ".";
    if (normalized === ".." || normalized.startsWith("../")) {
      throw new Error("应用沙箱路径不允许越出根目录。");
    }
    return normalized;
  }
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const normalized = posixPath.normalize(withSlash);
  return normalized || "/";
}

export function joinRemotePath(dir: string, name: string, runAsPackage?: string): string {
  const cleanName = name.trim();
  if (!cleanName || cleanName === "." || cleanName === ".." || cleanName.includes("/") || /[\0\r\n]/u.test(cleanName)) {
    throw new Error(`无效的文件或目录名：${name}`);
  }
  const base = normalizeRemotePath(dir, runAsPackage);
  if (runAsPackage) {
    return base === "." ? cleanName : `${base}/${cleanName}`;
  }
  return base === "/" ? `/${cleanName}` : `${base}/${cleanName}`;
}

export function detectMimeType(fileName: string): string {
  const ext = extname(fileName).toLowerCase();
  if (IMAGE_MIME_MAP[ext]) return IMAGE_MIME_MAP[ext];
  if (ext === ".json") return "application/json";
  if (ext === ".xml") return "application/xml";
  if (ext === ".html" || ext === ".htm") return "text/html";
  if (ext === ".css") return "text/css";
  if (ext === ".js" || ext === ".mjs") return "text/javascript";
  if (ext === ".csv") return "text/csv";
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".apk") return "application/vnd.android.package-archive";
  if (ext === ".zip") return "application/zip";
  if (TEXT_EXTENSIONS.has(ext)) return "text/plain";
  return "application/octet-stream";
}

function buildShellCmd(innerCmd: string, runAsPackage?: string): string {
  if (!runAsPackage) return innerCmd;
  const pkg = assertValidPackage(runAsPackage);
  return `run-as ${posixSingleQuote(pkg)} sh -c ${posixSingleQuote(innerCmd)}`;
}

// Parses standard Android toybox/toolbox `ls -la` output lines:
// Examples:
//   drwxrwx--x 4 u0_a190 u0_a190 4096 2025-11-21 10:20 shared_prefs
//   lrwxrwxrwx 1 root    root      21 2025-01-01 00:00 sdcard -> /storage/self/primary
//   -rw-r--r-- 1 shell   shell  12345 2025-12-12 08:15 my file name.txt
//   -rw-r--r--   root    shell   1024 2025-12-12 08:15 legacy_toolbox.txt
const LS_ISO_RE = /^([bcdlps-][rwxstST-]{9}[+@.]?)\s+(?:\d+\s+)?(\S+)\s+(\S+)\s+(?:(\d+),\s*\d+|(\d+))\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s+(.+)$/u;
const LS_MONTH_RE = /^([bcdlps-][rwxstST-]{9}[+@.]?)\s+(?:\d+\s+)?(\S+)\s+(\S+)\s+(?:(\d+),\s*\d+|(\d+))\s+([A-Z][a-z]{2}\s+\d{1,2}\s+(?:\d{2}:\d{2}|\d{4}))\s+(.+)$/u;

export function parseLsOutput(
  stdout: string,
  parentDir: string,
  options: { runAsPackage?: string; showHidden?: boolean } = {},
): ExplorerEntry[] {
  const entries: ExplorerEntry[] = [];
  const baseDir = normalizeRemotePath(parentDir, options.runAsPackage);

  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith("total ") || line.startsWith("ls:")) continue;

    const match = LS_ISO_RE.exec(line) ?? LS_MONTH_RE.exec(line);
    if (!match) continue;

    const permissions = match[1] ?? "";
    const owner = match[2];
    const group = match[3];
    const size = Number.parseInt(match[5] ?? match[4] ?? "0", 10) || 0;
    const modifiedAt = match[6] ?? "";
    const rawName = match[7] ?? "";

    const modeChar = permissions[0];
    let name = rawName;
    let symlinkTarget: string | undefined;
    let kind: ExplorerEntry["kind"] = "other";

    if (modeChar === "d") kind = "directory";
    else if (modeChar === "-") kind = "file";
    else if (modeChar === "l") {
      kind = "symlink";
      const arrowIdx = rawName.indexOf(" -> ");
      if (arrowIdx >= 0) {
        name = rawName.slice(0, arrowIdx);
        symlinkTarget = rawName.slice(arrowIdx + 4);
      }
    }

    if (!name || name === "." || name === "..") continue;
    const isHidden = name.startsWith(".");
    if (isHidden && !options.showHidden) continue;

    let fullPath: string;
    if (options.runAsPackage) {
      fullPath = baseDir === "." ? name : `${baseDir}/${name}`;
    } else {
      fullPath = baseDir === "/" ? `/${name}` : `${baseDir}/${name}`;
    }

    entries.push({
      name,
      path: fullPath,
      kind,
      size,
      permissions,
      owner,
      group,
      modifiedAt,
      symlinkTarget,
      isHidden,
    });
  }

  const kindRank = (kind: ExplorerEntry["kind"]) => {
    if (kind === "directory") return 0;
    if (kind === "symlink") return 1;
    return 2;
  };
  entries.sort((a, b) => {
    const rankDiff = kindRank(a.kind) - kindRank(b.kind);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });

  return entries;
}

export async function listRemoteDirectory(
  adbPath: string,
  serial: string,
  remotePath: string,
  options: { runAsPackage?: string; showHidden?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<ExplorerListResult> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const runAs = options.runAsPackage ? assertValidPackage(options.runAsPackage) : undefined;
  const normalized = normalizeRemotePath(remotePath, runAs);
  // Trailing slash ensures symlinks to directories (like /sdcard -> /storage/self/primary) list their contents.
  const targetForLs = normalized === "/" || normalized === "." ? normalized : `${normalized}/`;

  const innerCmd = `ls -la ${posixSingleQuote(targetForLs)}`;
  let res = await runCommand(adbPath, ["-s", cleanSerial, "shell", buildShellCmd(innerCmd, runAs)], {
    env: options.env,
    timeoutMs: 10_000,
    maxStdoutBytes: 4 * 1024 * 1024,
  });

  if (res.code !== 0 && targetForLs.endsWith("/") && normalized !== "/") {
    const fallbackCmd = `ls -la ${posixSingleQuote(normalized)}`;
    const retry = await runCommand(adbPath, ["-s", cleanSerial, "shell", buildShellCmd(fallbackCmd, runAs)], {
      env: options.env,
      timeoutMs: 10_000,
      maxStdoutBytes: 4 * 1024 * 1024,
    });
    if (retry.code === 0 || retry.stdout.trim()) {
      res = retry;
    }
  }

  const combinedErr = `${res.stderr}\n${res.stdout}`.trim();
  if (res.code !== 0 && !res.stdout.includes("total ") && parseLsOutput(res.stdout, normalized, { runAsPackage: runAs, showHidden: true }).length === 0) {
    if (/permission denied/iu.test(combinedErr)) {
      return {
        path: normalized,
        resolvedPath: normalized,
        entries: [],
        runAsPackage: runAs,
        warning: `无权读取目录 ${normalized}（Android 非 root 设备受限于权限，可尝试切换可调试应用的 run-as 沙箱或访问 /sdcard、/data/local/tmp）`,
      };
    }
    throw new Error(combinedErr || `读取目录失败：${normalized}`);
  }

  const entries = parseLsOutput(res.stdout, normalized, {
    runAsPackage: runAs,
    showHidden: options.showHidden,
  });

  const warning =
    res.code !== 0 && /permission denied/iu.test(combinedErr)
      ? "部分子项因设备权限限制未能读取。"
      : undefined;

  return {
    path: normalized,
    resolvedPath: normalized,
    entries,
    runAsPackage: runAs,
    warning,
  };
}

export async function listDebuggablePackages(
  adbPath: string,
  serial: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const script =
    "count=0; for p in $(pm list packages -3 2>/dev/null | sed 's/^package://'); do " +
    "count=$((count+1)); if [ \"$count\" -gt 80 ]; then break; fi; " +
    "if run-as \"$p\" true 2>/dev/null; then echo \"$p\"; fi; done";
  const res = await runCommand(adbPath, ["-s", cleanSerial, "shell", script], {
    env,
    timeoutMs: 12_000,
  });
  if (res.code !== 0 && !res.stdout.trim()) return [];
  return res.stdout
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .filter((l) => /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/u.test(l))
    .sort((a, b) => a.localeCompare(b));
}

export function formatHexDump(bytes: Uint8Array, maxBytes = MAX_HEX_PREVIEW_BYTES): string[] {
  const slice = bytes.subarray(0, maxBytes);
  const lines: string[] = [];
  for (let offset = 0; offset < slice.length; offset += 16) {
    const addr = offset.toString(16).padStart(8, "0");
    const hexParts: string[] = [];
    const asciiParts: string[] = [];
    for (let i = 0; i < 16; i += 1) {
      if (offset + i < slice.length) {
        const b = slice[offset + i] ?? 0;
        hexParts.push(b.toString(16).padStart(2, "0"));
        asciiParts.push(b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".");
      } else {
        hexParts.push("  ");
        asciiParts.push(" ");
      }
      if (i === 7) hexParts.push("");
    }
    lines.push(`${addr}  ${hexParts.join(" ")}  |${asciiParts.join("")}|`);
  }
  return lines;
}

function isLikelyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const b = buf[i] ?? 0;
    if (b === 0) return true;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) suspicious += 1;
  }
  return sampleLen > 0 && suspicious / sampleLen > 0.15;
}

async function statRemoteFileSize(
  adbPath: string,
  serial: string,
  remotePath: string,
  runAsPackage?: string,
  env?: NodeJS.ProcessEnv,
): Promise<number | undefined> {
  const cmd = `stat -c '%s' ${posixSingleQuote(remotePath)} 2>/dev/null || wc -c < ${posixSingleQuote(remotePath)} 2>/dev/null`;
  const res = await runCommand(adbPath, ["-s", serial, "shell", buildShellCmd(cmd, runAsPackage)], {
    env,
    timeoutMs: 5000,
  });
  if (res.code !== 0) return undefined;
  const num = Number.parseInt(res.stdout.trim().split(/\s+/u)[0] ?? "", 10);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

export async function previewRemoteFile(
  adbPath: string,
  serial: string,
  remotePath: string,
  options: { runAsPackage?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<ExplorerPreviewResult> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const runAs = options.runAsPackage ? assertValidPackage(options.runAsPackage) : undefined;
  const normalized = normalizeRemotePath(remotePath, runAs);
  const name = posixPath.basename(normalized);
  const ext = extname(name).toLowerCase();
  const mimeType = detectMimeType(name);

  const remoteSize = await statRemoteFileSize(adbPath, cleanSerial, normalized, runAs, options.env);
  const isImage = Boolean(IMAGE_MIME_MAP[ext]);

  if (isImage) {
    if (remoteSize !== undefined && remoteSize > MAX_IMAGE_PREVIEW_BYTES) {
      return {
        path: normalized,
        name,
        size: remoteSize,
        mimeType,
        previewKind: "unsupported",
        warning: `图片体积 ${(remoteSize / (1024 * 1024)).toFixed(1)} MiB 超过页内预览上限（8 MiB），请直接下载查看。`,
      };
    }
    const readArgs = runAs
      ? ["-s", cleanSerial, "exec-out", "run-as", runAs, "cat", normalized]
      : ["-s", cleanSerial, "exec-out", "cat", normalized];
    const bin = await runBinaryCommand(adbPath, readArgs, {
      env: options.env,
      timeoutMs: 20_000,
      maxStdoutBytes: MAX_IMAGE_PREVIEW_BYTES + 1,
    });
    if (bin.code !== 0) {
      throw new Error(bin.stderr.trim() || `读取图片失败：${normalized}`);
    }
    if (bin.stdout.length > MAX_IMAGE_PREVIEW_BYTES) {
      return {
        path: normalized,
        name,
        size: remoteSize ?? bin.stdout.length,
        mimeType,
        previewKind: "unsupported",
        warning: "图片体积超过 8 MiB 页内预览上限，请直接下载查看。",
      };
    }
    return {
      path: normalized,
      name,
      size: remoteSize ?? bin.stdout.length,
      mimeType,
      previewKind: "image",
      base64: bin.stdout.toString("base64"),
    };
  }

  // Read bounded prefix (up to MAX_TEXT_PREVIEW_BYTES + 1 to detect truncation)
  const limit = TEXT_EXTENSIONS.has(ext) ? MAX_TEXT_PREVIEW_BYTES : MAX_TEXT_PREVIEW_BYTES;
  const readCmd = `head -c ${String(limit + 1)} ${posixSingleQuote(normalized)}`;
  const readArgs = ["-s", cleanSerial, "exec-out", "sh", "-c", buildShellCmd(readCmd, runAs)];
  const bin = await runBinaryCommand(adbPath, readArgs, {
    env: options.env,
    timeoutMs: 15_000,
    maxStdoutBytes: limit + 1,
  });

  if (bin.code !== 0 && bin.stdout.length === 0) {
    throw new Error(bin.stderr.trim() || `读取文件失败：${normalized}`);
  }

  const truncated = bin.stdout.length > limit || (remoteSize !== undefined && remoteSize > limit);
  const bounded = bin.stdout.length > limit ? bin.stdout.subarray(0, limit) : bin.stdout;
  const effectiveSize = remoteSize ?? bounded.length;

  if (!TEXT_EXTENSIONS.has(ext) && isLikelyBinary(bounded)) {
    const hexTruncated = effectiveSize > MAX_HEX_PREVIEW_BYTES || bounded.length > MAX_HEX_PREVIEW_BYTES;
    return {
      path: normalized,
      name,
      size: effectiveSize,
      mimeType,
      previewKind: "hex",
      hexLines: formatHexDump(bounded, MAX_HEX_PREVIEW_BYTES),
      truncated: hexTruncated,
      warning: hexTruncated ? `二进制文件仅展示前 64 KiB 十六进制转储（总大小 ${String(effectiveSize)} 字节）。` : undefined,
    };
  }

  const text = bounded.toString("utf8");
  const lineCount = text ? text.split("\n").length : 0;
  return {
    path: normalized,
    name,
    size: effectiveSize,
    mimeType: mimeType === "application/octet-stream" ? "text/plain" : mimeType,
    previewKind: "text",
    text,
    lineCount,
    truncated,
    warning: truncated ? "文件超过 1 MiB，仅预览前 1 MiB 内容；完整内容请下载查看。" : undefined,
  };
}

async function pushLocalFileToRemote(
  adbPath: string,
  serial: string,
  localFilePath: string,
  remotePath: string,
  runAsPackage?: string,
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  if (!runAsPackage) {
    const res = await runCommand(adbPath, ["-s", serial, "push", localFilePath, remotePath], {
      env,
      timeoutMs: 120_000,
    });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || res.stdout.trim() || `上传文件失败（退出码 ${String(res.code)}）`);
    }
    return;
  }

  const pkg = assertValidPackage(runAsPackage);
  const stageName = `/data/local/tmp/zeonest-push-${randomUUID()}`;
  try {
    const pushRes = await runCommand(adbPath, ["-s", serial, "push", localFilePath, stageName], {
      env,
      timeoutMs: 120_000,
    });
    if (pushRes.code !== 0) {
      throw new Error(pushRes.stderr.trim() || pushRes.stdout.trim() || "暂存上传文件到 /data/local/tmp 失败");
    }
    const copyCmd = `cat ${posixSingleQuote(stageName)} > ${posixSingleQuote(remotePath)}`;
    const copyRes = await runCommand(adbPath, ["-s", serial, "shell", buildShellCmd(copyCmd, pkg)], {
      env,
      timeoutMs: 30_000,
    });
    if (copyRes.code !== 0) {
      throw new Error(copyRes.stderr.trim() || copyRes.stdout.trim() || "写入应用沙箱文件失败");
    }
  } finally {
    await runCommand(adbPath, ["-s", serial, "shell", `rm -f ${posixSingleQuote(stageName)}`], {
      env,
      timeoutMs: 5000,
    });
  }
}

export async function uploadBytesToDevice(
  adbPath: string,
  serial: string,
  remoteDir: string,
  fileName: string,
  bytes: Uint8Array,
  options: { runAsPackage?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ remotePath: string; size: number }> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  if (bytes.byteLength > MAX_BROWSER_TRANSFER_BYTES) {
    throw new Error("浏览器上传单文件上限为 32 MiB，大文件请使用「从宿主路径上传」。");
  }
  const runAs = options.runAsPackage ? assertValidPackage(options.runAsPackage) : undefined;
  const remotePath = joinRemotePath(remoteDir, fileName, runAs);
  const tempDir = await mkdtemp(join(tmpdir(), "zeonest-android-up-"));
  const localFile = join(tempDir, basename(fileName));
  try {
    await writeFile(localFile, bytes);
    await pushLocalFileToRemote(adbPath, cleanSerial, localFile, remotePath, runAs, options.env);
    return { remotePath, size: bytes.byteLength };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function uploadHostFileToDevice(
  adbPath: string,
  serial: string,
  remoteDir: string,
  hostPath: string,
  options: { runAsPackage?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ remotePath: string; size: number }> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const resolved = resolve(expandHomePath(hostPath, options.env));
  const st = await stat(resolved);
  if (!st.isFile()) {
    throw new Error(`宿主路径不是普通文件：${resolved}`);
  }
  const runAs = options.runAsPackage ? assertValidPackage(options.runAsPackage) : undefined;
  const remotePath = joinRemotePath(remoteDir, basename(resolved), runAs);
  await pushLocalFileToRemote(adbPath, cleanSerial, resolved, remotePath, runAs, options.env);
  return { remotePath, size: st.size };
}

async function pullRemoteToLocalFile(
  adbPath: string,
  serial: string,
  remotePath: string,
  destPath: string,
  options: { runAsPackage?: string; maxBytes?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<number> {
  if (!options.runAsPackage) {
    const res = await runCommand(adbPath, ["-s", serial, "pull", remotePath, destPath], {
      env: options.env,
      timeoutMs: 120_000,
    });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || res.stdout.trim() || `下载文件失败（退出码 ${String(res.code)}）`);
    }
    const st = await stat(destPath);
    if (options.maxBytes !== undefined && st.size > options.maxBytes) {
      throw new Error("文件体积超过浏览器下载上限（32 MiB），请使用「导出到宿主目录」。");
    }
    return st.size;
  }

  const pkg = assertValidPackage(options.runAsPackage);
  const limit = options.maxBytes ?? 256 * 1024 * 1024;
  const bin = await runBinaryCommand(adbPath, ["-s", serial, "exec-out", "run-as", pkg, "cat", remotePath], {
    env: options.env,
    timeoutMs: 120_000,
    maxStdoutBytes: limit + 1,
  });
  if (bin.code !== 0) {
    throw new Error(bin.stderr.trim() || `读取应用沙箱文件失败：${remotePath}`);
  }
  if (bin.stdout.length > limit) {
    throw new Error("文件体积超过传输上限，请缩小目标或导出至宿主目录。");
  }
  await writeFile(destPath, bin.stdout);
  return bin.stdout.length;
}

export async function downloadBytesFromDevice(
  adbPath: string,
  serial: string,
  remotePath: string,
  options: { runAsPackage?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ fileName: string; mimeType: string; size: number; bytes: Uint8Array }> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const runAs = options.runAsPackage ? assertValidPackage(options.runAsPackage) : undefined;
  const normalized = normalizeRemotePath(remotePath, runAs);
  const fileName = posixPath.basename(normalized);
  const remoteSize = await statRemoteFileSize(adbPath, cleanSerial, normalized, runAs, options.env);
  if (remoteSize !== undefined && remoteSize > MAX_BROWSER_TRANSFER_BYTES) {
    throw new Error("文件超过浏览器下载上限（32 MiB），请使用「导出到宿主目录」。");
  }

  const tempDir = await mkdtemp(join(tmpdir(), "zeonest-android-down-"));
  const localFile = join(tempDir, fileName);
  try {
    const size = await pullRemoteToLocalFile(adbPath, cleanSerial, normalized, localFile, {
      runAsPackage: runAs,
      maxBytes: MAX_BROWSER_TRANSFER_BYTES,
      env: options.env,
    });
    const buf = await readFile(localFile);
    return {
      fileName,
      mimeType: detectMimeType(fileName),
      size,
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function downloadDeviceFileToHost(
  adbPath: string,
  serial: string,
  remotePath: string,
  hostDir: string,
  options: { fileName?: string; runAsPackage?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ hostPath: string; size: number }> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const runAs = options.runAsPackage ? assertValidPackage(options.runAsPackage) : undefined;
  const normalized = normalizeRemotePath(remotePath, runAs);
  const resolvedDir = resolve(expandHomePath(hostDir, options.env));
  const dirStat = await stat(resolvedDir);
  if (!dirStat.isDirectory()) {
    throw new Error(`目标宿主路径不是目录：${resolvedDir}`);
  }
  const targetName = basename(options.fileName?.trim() || posixPath.basename(normalized));
  if (!targetName || targetName === "." || targetName === "..") {
    throw new Error("无效的目标文件名。");
  }
  const destPath = join(resolvedDir, targetName);
  const size = await pullRemoteToLocalFile(adbPath, cleanSerial, normalized, destPath, {
    runAsPackage: runAs,
    env: options.env,
  });
  return { hostPath: destPath, size };
}

export async function mkdirRemote(
  adbPath: string,
  serial: string,
  parentDir: string,
  name: string,
  options: { runAsPackage?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ path: string }> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const runAs = options.runAsPackage ? assertValidPackage(options.runAsPackage) : undefined;
  const target = joinRemotePath(parentDir, name, runAs);
  const cmd = `mkdir -p ${posixSingleQuote(target)}`;
  const res = await runCommand(adbPath, ["-s", cleanSerial, "shell", buildShellCmd(cmd, runAs)], {
    env: options.env,
    timeoutMs: 10_000,
  });
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || res.stdout.trim() || `创建目录失败：${target}`);
  }
  return { path: target };
}

export async function renameRemote(
  adbPath: string,
  serial: string,
  fromPath: string,
  toPath: string,
  options: { runAsPackage?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ path: string }> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const runAs = options.runAsPackage ? assertValidPackage(options.runAsPackage) : undefined;
  const cleanFrom = normalizeRemotePath(fromPath, runAs);
  const cleanTo = normalizeRemotePath(toPath, runAs);
  if (PROTECTED_DELETE_PATHS.has(cleanFrom)) {
    throw new Error(`禁止重命名系统受保护目录：${cleanFrom}`);
  }
  const cmd = `mv ${posixSingleQuote(cleanFrom)} ${posixSingleQuote(cleanTo)}`;
  const res = await runCommand(adbPath, ["-s", cleanSerial, "shell", buildShellCmd(cmd, runAs)], {
    env: options.env,
    timeoutMs: 10_000,
  });
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || res.stdout.trim() || `重命名失败：${cleanFrom}`);
  }
  return { path: cleanTo };
}

export async function deleteRemotePaths(
  adbPath: string,
  serial: string,
  paths: readonly string[],
  options: { runAsPackage?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ deleted: string[] }> {
  assertPosixHost();
  const cleanSerial = assertValidSerial(serial);
  const runAs = options.runAsPackage ? assertValidPackage(options.runAsPackage) : undefined;
  const normalized = paths.map((p) => normalizeRemotePath(p, runAs));
  for (const target of normalized) {
    if (PROTECTED_DELETE_PATHS.has(target)) {
      throw new Error(`禁止删除受保护的系统根目录：${target}`);
    }
  }
  const cmd = `rm -rf ${normalized.map((p) => posixSingleQuote(p)).join(" ")}`;
  const res = await runCommand(adbPath, ["-s", cleanSerial, "shell", buildShellCmd(cmd, runAs)], {
    env: options.env,
    timeoutMs: 15_000,
  });
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || res.stdout.trim() || "删除设备文件失败。");
  }
  return { deleted: normalized };
}

export async function browseHostDirectory(
  rawPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<HostBrowseResult> {
  assertPosixHost();
  const homePath = env.HOME || homedir();
  const target = rawPath?.trim() ? resolve(expandHomePath(rawPath, env)) : homePath;
  const st = await stat(target);
  if (!st.isDirectory()) {
    throw new Error(`宿主路径不是目录：${target}`);
  }

  const dirents = await readdir(target, { withFileTypes: true });
  const entries: HostBrowseEntry[] = [];
  for (const dirent of dirents) {
    if (dirent.name.startsWith(".")) continue;
    const full = join(target, dirent.name);
    if (dirent.isDirectory()) {
      entries.push({ name: dirent.name, path: full, kind: "directory", size: 0 });
    } else if (dirent.isFile()) {
      let size = 0;
      try {
        size = (await stat(full)).size;
      } catch {
        // ignore
      }
      entries.push({ name: dirent.name, path: full, kind: "file", size });
    }
    if (entries.length >= 300) break;
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });

  const parentDir = dirname(target);
  return {
    path: target,
    parent: parentDir === target ? undefined : parentDir,
    homePath,
    entries,
  };
}
