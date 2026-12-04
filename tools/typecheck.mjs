import path from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { loadFeatures, projectRoot, renderEntry } from "./features.mjs";

// Minimal cross-runtime JS/RN globals for shared & client typechecks without leaking Node globals
// (process, Buffer, __dirname, NodeJS, etc.) into non-server runtimes.
const CROSS_RUNTIME_GLOBALS = `
declare var console: {
  log(...data: unknown[]): void;
  info(...data: unknown[]): void;
  warn(...data: unknown[]): void;
  error(...data: unknown[]): void;
  debug(...data: unknown[]): void;
};
declare function setTimeout(handler: (...args: unknown[]) => void, timeout?: number): number;
declare function clearTimeout(id?: number): void;
declare function setInterval(handler: (...args: unknown[]) => void, timeout?: number): number;
declare function clearInterval(id?: number): void;
declare const performance: { now(): number };
interface URLSearchParams {
  get(name: string): string | null;
  getAll(name: string): string[];
  has(name: string): boolean;
  set(name: string, value: string): void;
  append(name: string, value: string): void;
  delete(name: string): void;
  entries(): IterableIterator<[string, string]>;
  toString(): string;
}
declare var URLSearchParams: {
  new (init?: string | Record<string, string> | [string, string][]): URLSearchParams;
};
interface URL {
  href: string;
  readonly origin: string;
  protocol: string;
  username: string;
  password: string;
  host: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  readonly searchParams: URLSearchParams;
  hash: string;
  toString(): string;
  toJSON(): string;
}
declare var URL: {
  new (url: string, base?: string | URL): URL;
  canParse?(url: string, base?: string | URL): boolean;
};
`;

function classifyRuntimeFile(root, file) {
  const rel = path.relative(root, file).split(path.sep);
  if (rel[0] === "index.client.tsx") return "client";
  if (rel[0] === "index.server.ts") return "server";
  if (rel[0] === "shell" && ["client", "server", "shared"].includes(rel[1])) return rel[1];
  if (rel[0] === "kit" && rel[1] === "client") return "client";
  if (rel[0] === "features" && rel[1] && ["client", "server", "shared"].includes(rel[2])) return rel[2];
  return null;
}

function runTsProgram(root, fileNames, options, virtual, label) {
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  const directoryExists = host.directoryExists.bind(host);
  host.directoryExists = (directory) =>
    [...virtual.keys()].some((file) => path.dirname(file) === directory) || directoryExists(directory);
  const fileExists = host.fileExists.bind(host);
  const readFile = host.readFile.bind(host);
  host.fileExists = (file) => virtual.has(file) || fileExists(file);
  host.readFile = (file) => virtual.get(file) ?? readFile(file);
  host.getSourceFile = (file, version, onError, shouldCreate) =>
    virtual.has(file)
      ? ts.createSourceFile(file, virtual.get(file), version, true)
      : getSourceFile(file, version, onError, shouldCreate);
  const program = ts.createProgram(fileNames, options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length) {
    const formatted = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: (file) => file,
      getCurrentDirectory: () => root,
      getNewLine: () => "\n",
    });
    throw new Error(`[typecheck:${label}]\n${formatted}`);
  }
}

/**
 * Typecheck runtime code per target runtime (shared without React/Node, client without Node,
 * server without React) alongside the ephemeral native composition, plus optional test checks.
 */
export async function typecheck(root = projectRoot, tests = true) {
  root = realpathSync(root);
  const features = await loadFeatures(root);
  const baseRead = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
  if (baseRead.error) throw new Error(ts.flattenDiagnosticMessageText(baseRead.error.messageText, "\n"));
  const baseParsed = ts.parseJsonConfigFileContent(baseRead.config, ts.sys, root);
  if (baseParsed.errors.length) {
    throw new Error(ts.formatDiagnosticsWithColorAndContext(baseParsed.errors, {
      getCanonicalFileName: (file) => file,
      getCurrentDirectory: () => root,
      getNewLine: () => "\n",
    }));
  }

  const globalsPath = path.join(root, ".zeonest-runtime-globals.d.ts");
  const clientEntryPath = path.join(root, ".zeonest-entry.client.ts");
  const serverEntryPath = path.join(root, ".zeonest-entry.server.ts");
  const clientBundleDts = path.join(root, "client", "bundle.d.ts");
  const serverBundleDts = path.join(root, "server", "bundle.d.ts");

  const sharedFiles = baseParsed.fileNames.filter((file) => classifyRuntimeFile(root, file) === "shared");
  const clientFiles = baseParsed.fileNames.filter((file) => {
    const kind = classifyRuntimeFile(root, file);
    return kind === "client" || kind === "shared";
  });
  const serverFiles = baseParsed.fileNames.filter((file) => {
    const kind = classifyRuntimeFile(root, file);
    return kind === "server" || kind === "shared";
  });

  // 1. Shared runtime: neither Node nor React globals.
  if (sharedFiles.length) {
    const virtual = new Map([[globalsPath, CROSS_RUNTIME_GLOBALS]]);
    runTsProgram(root, [...sharedFiles, globalsPath], { ...baseParsed.options, types: [], jsx: undefined }, virtual, "shared");
  }

  // 2. Client runtime + ephemeral client composition: React types only, no Node globals.
  {
    const virtual = new Map([
      [globalsPath, CROSS_RUNTIME_GLOBALS],
      [clientEntryPath, renderEntry(features, "client")],
      [
        clientBundleDts,
        'import type { PluginClientContribution } from "@getpaseo/plugin/client"; declare const contribute: PluginClientContribution; export default contribute;',
      ],
    ]);
    runTsProgram(
      root,
      [...clientFiles, globalsPath, clientEntryPath, clientBundleDts],
      { ...baseParsed.options, types: ["react"] },
      virtual,
      "client",
    );
  }

  // 3. Server runtime + ephemeral server composition: Node types only, no React globals.
  {
    const virtual = new Map([
      [serverEntryPath, renderEntry(features, "server")],
      [
        serverBundleDts,
        'import type { PluginServerContribution } from "@getpaseo/plugin/server"; declare const contribute: PluginServerContribution; export default contribute;',
      ],
    ]);
    runTsProgram(
      root,
      [...serverFiles, serverEntryPath, serverBundleDts],
      { ...baseParsed.options, types: ["node"], jsx: undefined },
      virtual,
      "server",
    );
  }

  // 4. Test suite typecheck (when requested).
  if (tests) {
    const testRead = ts.readConfigFile(path.join(root, "tsconfig.tests.json"), ts.sys.readFile);
    if (testRead.error) throw new Error(ts.flattenDiagnosticMessageText(testRead.error.messageText, "\n"));
    const testParsed = ts.parseJsonConfigFileContent(testRead.config, ts.sys, root);
    if (testParsed.errors.length) {
      throw new Error(ts.formatDiagnosticsWithColorAndContext(testParsed.errors, {
        getCanonicalFileName: (file) => file,
        getCurrentDirectory: () => root,
        getNewLine: () => "\n",
      }));
    }
    const virtual = new Map([
      [clientEntryPath, renderEntry(features, "client")],
      [serverEntryPath, renderEntry(features, "server")],
      [
        clientBundleDts,
        'import type { PluginClientContribution } from "@getpaseo/plugin/client"; declare const contribute: PluginClientContribution; export default contribute;',
      ],
      [
        serverBundleDts,
        'import type { PluginServerContribution } from "@getpaseo/plugin/server"; declare const contribute: PluginServerContribution; export default contribute;',
      ],
    ]);
    runTsProgram(root, [...testParsed.fileNames, ...virtual.keys()], testParsed.options, virtual, "tests");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const tests = !process.argv.includes("--runtime");
    await typecheck(projectRoot, tests);
    console.log(tests
      ? "Per-runtime (shared/client/server), ephemeral native composition and test types passed."
      : "Per-runtime (shared/client/server) and ephemeral native composition types passed.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
