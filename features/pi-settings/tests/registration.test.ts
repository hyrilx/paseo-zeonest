import assert from "node:assert/strict";
import test from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contributeSettings from "../server/settings";
import { listWorkspaces, readSnapshot } from "../shared/contracts";

test("configuration RPCs register while business is disabled and teardown blocks late initialization", async () => {
  const handlers = new Map<string, (input: any, context: any) => any>();
  let settingsRegistered = false;
  const cleanup = contributeSettings({
    registerSettings: () => { settingsRegistered = true; return { read: async () => ({ status: "ready", revision: "1", values: { agentDir: "", piExecutable: "pi", confirmDiff: true } }), subscribe: () => () => {} }; },
    handle: (contract: { name: string }, handler: (input: any, context: any) => any) => handlers.set(contract.name, handler),
  } as unknown as PluginServerContext);
  assert.equal(settingsRegistered, true);
  assert.equal(handlers.size, 22);
  cleanup(); cleanup();
  await assert.rejects(async () => handlers.get(readSnapshot.name)!({}, { paseo: {} }), /服务已停止/);
});

test("workspace selector follows native pagination and does not include archived entries", async () => {
  const handlers = new Map<string, (input: any, context: any) => any>();
  const cleanup = contributeSettings({ handle: (contract: { name: string }, handler: (input: any, context: any) => any) => handlers.set(contract.name, handler) } as unknown as PluginServerContext);
  const cursors: (string | undefined)[] = [];
  const entry = (id: string, archivingAt: string | null = null) => ({ id, name: id, projectRootPath: `/root/${id}`, workspaceDirectory: `/worktrees/${id}`, archivingAt });
  const context = { paseo: { workspaces: { list: async (options: { page: { cursor?: string } }) => {
    cursors.push(options.page.cursor);
    return options.page.cursor ? { entries: [entry("two"), entry("archived", "now")], pageInfo: { hasMore: false, nextCursor: null } } : { entries: [entry("one")], pageInfo: { hasMore: true, nextCursor: "next" } };
  } } } };
  assert.deepEqual(await handlers.get(listWorkspaces.name)!({}, context), [
    { id: "one", name: "one", directory: "/worktrees/one" }, { id: "two", name: "two", directory: "/worktrees/two" },
  ]);
  assert.deepEqual(cursors, [undefined, "next"]); cleanup();
});

test("workspace selector and snapshot lookup handle Paseo 0.22.1 projectless, empty-directory and trailing-space workspaces", async (t) => {
  const { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-settings-projectless-")));
  const homeDir = join(root, "home");
  const agentDir = join(root, "agent");
  const standaloneDir = join(root, "standalone");
  const trimmedDir = join(root, "demo");
  const trailingSpaceDir = join(root, "demo ");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(standaloneDir, ".pi"), { recursive: true });
  mkdirSync(join(trimmedDir, ".pi"), { recursive: true });
  mkdirSync(join(trailingSpaceDir, ".pi"), { recursive: true });
  writeFileSync(join(standaloneDir, ".pi", "settings.json"), '{"defaultModel":"standalone-model"}\n');
  writeFileSync(join(trimmedDir, ".pi", "settings.json"), '{"defaultModel":"trimmed-wrong-model"}\n');
  writeFileSync(join(trailingSpaceDir, ".pi", "settings.json"), '{"defaultModel":"trailing-space-model"}\n');

  const prevHome = process.env.HOME;
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.HOME = homeDir;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(root, { recursive: true, force: true });
  });

  const handlers = new Map<string, (input: any, context: any) => any>();
  const cleanup = contributeSettings({
    registerSettings: () => ({
      read: async () => ({ status: "ready", revision: "1", values: { agentDir, piExecutable: "pi", confirmDiff: true } }),
      subscribe: () => () => {},
    }),
    handle: (contract: { name: string }, handler: (input: any, context: any) => any) => handlers.set(contract.name, handler),
  } as unknown as PluginServerContext);
  t.after(() => cleanup());

  const workspaceEntries = [
    { id: "standalone", name: "standalone", title: "独立目录", projectId: null, projectRootPath: null, workspaceDirectory: standaloneDir, archivingAt: null },
    { id: "trailing-space", name: "demo ", title: "末尾空格目录", projectId: null, projectRootPath: null, workspaceDirectory: trailingSpaceDir, archivingAt: null },
    { id: "empty-dir", name: "empty-dir", projectId: null, projectRootPath: null, workspaceDirectory: "", archivingAt: null },
    { id: "blank-dir", name: "blank-dir", projectId: null, projectRootPath: null, workspaceDirectory: "   ", archivingAt: null },
  ];
  const byId = new Map(workspaceEntries.map((item) => [item.id, item]));
  const context = {
    paseo: {
      workspaces: {
        list: async () => ({ entries: workspaceEntries, pageInfo: { hasMore: false, nextCursor: null } }),
        ref: (id: string) => ({ refresh: async () => byId.get(id) ?? null }),
      },
    },
  };

  const listed = listWorkspaces.output.parse(
    await handlers.get(listWorkspaces.name)!(listWorkspaces.input.parse({}), context),
  );
  assert.deepEqual(listed, [
    { id: "standalone", name: "独立目录", directory: standaloneDir },
    { id: "trailing-space", name: "末尾空格目录", directory: trailingSpaceDir },
  ]);

  await assert.rejects(
    async () => handlers.get(readSnapshot.name)!(readSnapshot.input.parse({ workspaceId: "empty-dir" }), context),
    /工作区未提供有效目录/,
  );

  const standaloneSnapshot = readSnapshot.output.parse(
    await handlers.get(readSnapshot.name)!(readSnapshot.input.parse({ workspaceId: "standalone" }), context),
  );
  assert.deepEqual(standaloneSnapshot.scope, { workspaceId: "standalone" });
  assert.equal(standaloneSnapshot.directory, standaloneDir);
  const standaloneSettings = standaloneSnapshot.documents.find((doc) => doc.kind === "settings");
  assert.equal(standaloneSettings?.path, join(standaloneDir, ".pi", "settings.json"));
  assert.match(standaloneSettings?.text ?? "", /standalone-model/);

  const trailingSnapshot = readSnapshot.output.parse(
    await handlers.get(readSnapshot.name)!(readSnapshot.input.parse({ workspaceId: "trailing-space" }), context),
  );
  assert.deepEqual(trailingSnapshot.scope, { workspaceId: "trailing-space" });
  assert.equal(trailingSnapshot.directory, trailingSpaceDir);
  const trailingSettings = trailingSnapshot.documents.find((doc) => doc.kind === "settings");
  assert.equal(trailingSettings?.path, join(trailingSpaceDir, ".pi", "settings.json"));
  assert.match(trailingSettings?.text ?? "", /trailing-space-model/);
  assert.doesNotMatch(trailingSettings?.text ?? "", /trimmed-wrong-model/);
});
