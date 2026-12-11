import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  TAB_AUTO_NAMING_HELPER_METADATA_KEY,
  TAB_AUTO_NAMING_METADATA_KEY,
  preferences,
  type TabAutoNamingPreferences,
} from "../shared/settings";
import {
  listPaseoModelsRpc,
  renameAgentRpc,
  secretSaveRpc,
  secretStatusRpc,
  testNamingRpc,
  toggleAgentLockRpc,
} from "../shared/contracts";
import { createSecretStore, maskSecret, scrubSecret } from "../server/secrets";
import { createCliAgentRenamer } from "../server/cli-renamer";
import { discoverHttpModels, generateTitleWithEngine } from "../server/llm-client";
import { createTabAutoNamingService } from "../server/naming-service";
import contributeSettings from "../server/settings";
import contributeRpc from "../server/rpc";
import contributeServer from "../server/index";

function makeConfig(overrides: Partial<TabAutoNamingPreferences> = {}): TabAutoNamingPreferences {
  return {
    ...preferences.schema.parse({}),
    ...overrides,
  };
}

interface MockAgentState {
  id: string;
  workspaceId: string | null;
  parentAgentId: string | null;
  provider: string;
  model: string | null;
  cwd: string;
  title: string | null;
  background: boolean;
  metadata: Record<string, unknown>;
  timeline: Array<{ type: "user_message" | "assistant_message"; text: string }>;
}

function createFakePaseo(initialAgents: MockAgentState[] = []) {
  const agents = new Map<string, MockAgentState>(
    initialAgents.map((agent) => [agent.id, { ...agent, metadata: { ...agent.metadata }, timeline: [...agent.timeline] }]),
  );
  const createdBackgroundAgents: Array<{
    options: Record<string, unknown>;
    archived: boolean;
  }> = [];
  let helperBehavior: (prompt: string) => Promise<{ status: "idle" | "error" | "timeout"; lastMessage: string | null; error: string | null }> =
    async () => ({ status: "idle", lastMessage: "默认生成标题", error: null });

  const paseo = {
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "pi",
            label: "Pi",
            status: "ready",
            enabled: true,
            models: [
              {
                provider: "pi",
                id: "deepseek/deepseek-flash",
                label: "DeepSeek Flash",
                isSelectable: true,
                thinkingOptions: [{ id: "off", label: "Off" }, { id: "low", label: "Low" }],
              },
            ],
          },
          {
            provider: "claude",
            label: "Claude",
            status: "unavailable",
            enabled: false,
            models: [],
          },
        ],
      }),
    },
    agents: {
      create: async (options: Record<string, unknown>) => {
        const record = { options, archived: false };
        createdBackgroundAgents.push(record);
        return {
          id: `helper-${createdBackgroundAgents.length}`,
          waitForFinish: async () => helperBehavior(String(options.prompt ?? "")),
          timeline: {
            refetch: async () => ({ entries: [] }),
          },
          archive: async () => {
            record.archived = true;
            return { archivedAt: new Date().toISOString() };
          },
        };
      },
      ref: (agentId: string) => ({
        id: agentId,
        refresh: async () => {
          const state = agents.get(agentId);
          if (!state) return null;
          return {
            agent: {
              id: state.id,
              workspaceId: state.workspaceId,
              provider: state.provider,
              cwd: state.cwd,
              title: state.title,
              background: state.background,
              metadata: { ...state.metadata },
              runtimeInfo: {
                provider: state.provider,
                sessionId: null,
                model: state.model,
              },
            },
            project: null,
          };
        },
        setMetadata: async (patch: Record<string, unknown>) => {
          const state = agents.get(agentId);
          if (!state) throw new Error("Agent not found");
          for (const [key, value] of Object.entries(patch)) {
            if (value === null) delete state.metadata[key];
            else state.metadata[key] = value;
          }
        },
        timeline: {
          refetch: async () => {
            const state = agents.get(agentId);
            if (!state) return { entries: [] };
            return {
              entries: state.timeline.map((item, idx) => ({
                seqStart: idx + 1,
                item,
              })),
            };
          },
        },
      }),
    },
  };

  return {
    paseo: paseo as unknown as PaseoApi,
    agents,
    createdBackgroundAgents,
    setHelperBehavior(fn: typeof helperBehavior) {
      helperBehavior = fn;
    },
  };
}

test("SecretStore persists API key with 0o700 dir, 0o600 file, masked status and scrubs secrets", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "zeonest-tab-naming-secrets-"));
  try {
    const filePath = path.join(dir, "nested", "secrets.json");
    const store = createSecretStore({ filePath });

    assert.deepEqual(await store.getStatus(), { hasApiKey: false, maskedKey: null });
    assert.equal(await store.readApiKey(), null);

    const saved = await store.saveApiKey("  sk-test-secret-987654  ");
    assert.equal(saved.hasApiKey, true);
    assert.equal(saved.maskedKey, maskSecret("sk-test-secret-987654"));
    assert.ok(saved.maskedKey && !saved.maskedKey.includes("secret"));
    assert.equal(await store.readApiKey(), "sk-test-secret-987654");

    const dirStat = await stat(path.dirname(filePath));
    const fileStat = await stat(filePath);
    assert.equal(dirStat.mode & 0o777, 0o700);
    assert.equal(fileStat.mode & 0o777, 0o600);

    assert.equal(
      scrubSecret("Upstream rejected key sk-test-secret-987654 for request", "sk-test-secret-987654"),
      "Upstream rejected key [REDACTED] for request",
    );

    const cleared = await store.saveApiKey("   ");
    assert.deepEqual(cleared, { hasApiKey: false, maskedKey: null });
    assert.equal(await store.readApiKey(), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("createCliAgentRenamer verifies workerPid, uses fallback binary on ENOENT and updates agent name", async () => {
  const calls: Array<{ bin: string; args: string[] }> = [];
  const renamer = createCliAgentRenamer({
    env: { PASEO_HOME: "/tmp/paseo-test-home", PASEO_HOST: "remote:9999" },
    parentPid: 4242,
    resolveBinary: () => "/opt/homebrew/bin/paseo",
    exec: (async (bin: string, args: readonly string[]) => {
      calls.push({ bin, args: [...args] });
      if (bin === "paseo") {
        const error = Object.assign(new Error("spawn paseo ENOENT"), { code: "ENOENT" });
        throw error;
      }
      if (args[0] === "daemon") {
        return { stdout: JSON.stringify({ workerPid: 4242 }), stderr: "" };
      }
      return { stdout: JSON.stringify({ ok: true }), stderr: "" };
    }) as never,
  });

  await renamer.renameAgent("agent-123", "修复并发锁表");
  assert.equal(calls.length, 3);
  assert.equal(calls[1]?.bin, "/opt/homebrew/bin/paseo");
  assert.deepEqual(calls[2]?.args, [
    "agent",
    "update",
    "agent-123",
    "--name",
    "修复并发锁表",
    "--home",
    "/tmp/paseo-test-home",
    "--json",
  ]);

  // Mismatched workerPid must refuse rename
  const mismatched = createCliAgentRenamer({
    env: { PASEO_HOME: "/tmp/paseo-test-home" },
    parentPid: 9999,
    exec: (async () => ({ stdout: JSON.stringify({ workerPid: 1111 }), stderr: "" })) as never,
  });
  await assert.rejects(
    () => mismatched.renameAgent("agent-123", "不允许写入"),
    /workerPid|当前插件宿主/,
  );
});

test("llm-client supports OpenAI/Anthropic HTTP, rejects non-http URLs, scrubs API key and archives Paseo helpers", async () => {
  // Reject non-http(s) URL
  await assert.rejects(
    () => generateTitleWithEngine({
      config: makeConfig({ engine: "http", httpBaseUrl: "file:///etc/passwd", httpModel: "gpt-4o-mini" }),
      promptPair: { systemPrompt: "sys", userPrompt: "usr" },
      apiKey: "sk-sensitive-1234",
      paseo: createFakePaseo().paseo,
    }),
    /http\(s\)/i,
  );

  // OpenAI HTTP success
  const requests: Array<{ url: string; headers: Record<string, string>; body?: string }> = [];
  const openaiResult = await generateTitleWithEngine({
    config: makeConfig({
      engine: "http",
      httpProtocol: "openai",
      httpBaseUrl: "https://api.example.com/v1",
      httpModel: "gpt-4o-mini",
    }),
    promptPair: { systemPrompt: "sys", userPrompt: "usr" },
    apiKey: "sk-secret-abcd",
    paseo: createFakePaseo().paseo,
    fetchImpl: (async (url: string | URL, init?: RequestInit) => {
      requests.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "新增自动命名功能" } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch,
  });
  assert.equal(openaiResult.rawOutput, "新增自动命名功能");
  assert.equal(requests[0]?.url, "https://api.example.com/v1/chat/completions");
  assert.equal(requests[0]?.headers.Authorization, "Bearer sk-secret-abcd");

  // Anthropic HTTP error scrubs API key
  await assert.rejects(
    () => generateTitleWithEngine({
      config: makeConfig({
        engine: "http",
        httpProtocol: "anthropic",
        httpBaseUrl: "https://api.anthropic.com",
        httpModel: "claude-haiku-4-5",
      }),
      promptPair: { systemPrompt: "sys", userPrompt: "usr" },
      apiKey: "sk-ant-verysecret",
      paseo: createFakePaseo().paseo,
      fetchImpl: (async () => new Response(
        "Invalid key sk-ant-verysecret rejected",
        { status: 401 },
      )) as typeof fetch,
    }),
    (error: Error) => {
      assert.doesNotMatch(error.message, /sk-ant-verysecret/);
      assert.match(error.message, /\[REDACTED\]/);
      return true;
    },
  );

  // Discover HTTP models
  const models = await discoverHttpModels(
    { protocol: "openai", baseUrl: "https://api.example.com/v1", apiKey: "sk-secret-abcd" },
    (async () => new Response(
      JSON.stringify({ data: [{ id: "gpt-4o-mini" }, { id: "gpt-4.1-nano" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as typeof fetch,
  );
  assert.deepEqual(models, ["gpt-4.1-nano", "gpt-4o-mini"]);

  // Paseo engine always archives helper agent even on failure
  const fake = createFakePaseo();
  fake.setHelperBehavior(async () => ({ status: "timeout", lastMessage: null, error: "timed out" }));
  await assert.rejects(
    () => generateTitleWithEngine({
      config: makeConfig({ engine: "paseo", paseoModelMode: "fixed", paseoProviderModel: "pi/deepseek/deepseek-flash" }),
      promptPair: { systemPrompt: "sys", userPrompt: "usr" },
      apiKey: null,
      paseo: fake.paseo,
      agentContext: { provider: "pi", model: "deepseek/deepseek-flash", cwd: "/tmp/demo" },
    }),
  );
  assert.equal(fake.createdBackgroundAgents.length, 1);
  assert.equal(fake.createdBackgroundAgents[0]?.options.background, true);
  assert.equal(
    (fake.createdBackgroundAgents[0]?.options.metadata as Record<string, unknown>)[TAB_AUTO_NAMING_HELPER_METADATA_KEY],
    true,
  );
  assert.equal(fake.createdBackgroundAgents[0]?.archived, true);
});

test("TabAutoNamingService handles timing, periodic KEEP, manual rename lock, pre-write race, concurrency and cleanup guards", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "zeonest-tab-naming-svc-"));
  try {
    let currentConfig = makeConfig({
      engine: "paseo",
      paseoModelMode: "follow_agent",
      triggerMode: "periodic",
      periodicIntervalTurns: 2,
      maxAutoRenames: 3,
      overwritePolicy: "smart",
    });
    const fake = createFakePaseo([
      {
        id: "agent-1",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "pi",
        model: "deepseek/deepseek-flash",
        cwd: "/tmp/demo",
        title: "Paseo Default",
        background: false,
        metadata: {},
        timeline: [
          { type: "user_message", text: "帮我实现 Tab 自动命名" },
          { type: "assistant_message", text: "好的，我们来设计双引擎自动命名。" },
        ],
      },
      {
        id: "agent-explicit",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "pi",
        model: "deepseek/deepseek-flash",
        cwd: "/tmp/demo",
        title: "用户新建时写的标题",
        background: false,
        metadata: {},
        timeline: [
          { type: "user_message", text: "随便聊聊" },
          { type: "assistant_message", text: "好呀" },
        ],
      },
    ]);
    const renamed: Array<{ agentId: string; title: string }> = [];
    const secretStore = createSecretStore({ filePath: path.join(dir, "secrets.json") });
    const service = createTabAutoNamingService({
      readSettings: async () => currentConfig,
      secretStore,
      renamer: {
        renameAgent: async (agentId, title) => {
          renamed.push({ agentId, title });
          const state = fake.agents.get(agentId);
          if (state) state.title = title;
        },
      },
    });

    // Record explicit creation title -> smart policy skips it
    await service.handleAgentCreated(
      {
        id: "agent-explicit",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "pi",
        cwd: "/tmp/demo",
        title: "用户新建时写的标题",
        background: false,
        metadata: {},
      },
      fake.paseo,
    );
    await service.handleTurnEvent(
      "turn_after",
      {
        agent: {
          id: "agent-explicit",
          workspaceId: "ws-1",
          parentAgentId: null,
          provider: "pi",
          cwd: "/tmp/demo",
          title: "用户新建时写的标题",
          background: false,
          metadata: fake.agents.get("agent-explicit")!.metadata as never,
        },
        turnId: "t1",
        outcome: { kind: "completed" },
      },
      fake.paseo,
      () => true,
    );
    assert.equal(renamed.length, 0);

    // Concurrent turn_after on agent-1 coalesces into 1 LLM call
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    fake.setHelperBehavior(async () => {
      await firstGate;
      return { status: "idle", lastMessage: "Tab 自动命名设计", error: null };
    });

    const hookPayload = {
      agent: {
        id: "agent-1",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "pi",
        cwd: "/tmp/demo",
        title: "Paseo Default",
        background: false,
        metadata: {},
      },
      turnId: "t1",
      outcome: { kind: "completed" as const },
    };
    const p1 = service.handleTurnEvent("turn_after", hookPayload, fake.paseo, () => true);
    const p2 = service.handleTurnEvent("turn_after", hookPayload, fake.paseo, () => true);
    releaseFirst();
    await Promise.all([p1, p2]);

    assert.equal(fake.createdBackgroundAgents.length, 1);
    assert.deepEqual(renamed, [{ agentId: "agent-1", title: "Tab 自动命名设计" }]);

    // Periodic re-evaluation on turn 3 returning KEEP keeps title without calling renamer
    const a1 = fake.agents.get("agent-1")!;
    a1.timeline.push(
      { type: "user_message", text: "继续完善细节" },
      { type: "assistant_message", text: "好的" },
      { type: "user_message", text: "补一下单测" },
      { type: "assistant_message", text: "已补齐" },
    );
    fake.setHelperBehavior(async () => ({ status: "idle", lastMessage: "KEEP", error: null }));
    await service.handleTurnEvent(
      "turn_after",
      { ...hookPayload, agent: { ...hookPayload.agent, title: a1.title, metadata: a1.metadata as never }, turnId: "t3" },
      fake.paseo,
      () => true,
    );
    assert.equal(renamed.length, 1);

    // Pre-write race check: user manually renames agent-1 while LLM is generating on turn 5 -> abort write & lock!
    a1.timeline.push(
      { type: "user_message", text: "顺便聊下部署" },
      { type: "assistant_message", text: "好的" },
      { type: "user_message", text: "排查 Docker 镜像" },
      { type: "assistant_message", text: "检查 Dockerfile" },
    );
    fake.setHelperBehavior(async () => {
      // Simulate user renaming while model is thinking!
      a1.title = "用户抢先手动改名";
      return { status: "idle", lastMessage: "排查 Docker 镜像", error: null };
    });
    await service.handleTurnEvent(
      "turn_after",
      { ...hookPayload, agent: { ...hookPayload.agent, title: a1.title, metadata: a1.metadata as never }, turnId: "t5" },
      fake.paseo,
      () => true,
    );
    assert.equal(renamed.length, 1);
    assert.equal(a1.title, "用户抢先手动改名");
    assert.equal((a1.metadata[TAB_AUTO_NAMING_METADATA_KEY] as Record<string, unknown>).locked, true);

    // Manual renameAgentNow forces rename even when locked
    fake.setHelperBehavior(async () => ({ status: "idle", lastMessage: "Docker 镜像排查", error: null }));
    const manual = await service.renameAgentNow(
      { agentId: "agent-1", extraInstruction: "简短一点", force: true },
      fake.paseo,
      () => true,
    );
    assert.equal(manual.changed, true);
    assert.equal(manual.title, "Docker 镜像排查");
    assert.equal(a1.title, "Docker 镜像排查");

    // Late async result after isStillActive() turns false writes nothing
    let active = true;
    fake.setHelperBehavior(async () => {
      active = false;
      return { status: "idle", lastMessage: "迟到的标题", error: null };
    });
    const stale = await service.renameAgentNow(
      { agentId: "agent-1", force: true },
      fake.paseo,
      () => active,
    );
    assert.equal(stale.changed, false);
    assert.equal(a1.title, "Docker 镜像排查");

    // Toggle lock RPC helper
    const lockedRes = await service.toggleAgentLock({ agentId: "agent-1" }, fake.paseo);
    assert.equal(lockedRes.locked, true);
    const unlockedRes = await service.toggleAgentLock({ agentId: "agent-1" }, fake.paseo);
    assert.equal(unlockedRes.locked, false);

    currentConfig = makeConfig({ engine: "paseo" });
    service.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("RPC lifecycle guards: settings RPCs work when disabled, business RPCs reject when disabled or after cleanup", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "zeonest-tab-naming-rpc-"));
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = dir;
  try {
    const handlers = new Map<string, (input: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown> | unknown>();
    const hooks = new Map<string, Array<(...args: unknown[]) => Promise<unknown>>>();
    const fake = createFakePaseo([
      {
        id: "agent-rpc",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "pi",
        model: "deepseek/deepseek-flash",
        cwd: "/tmp/demo",
        title: null,
        background: false,
        metadata: {},
        timeline: [{ type: "user_message", text: "测试 RPC" }],
      },
    ]);

    const mockServer = {
      registerSettings: () => ({
        read: async () => ({ status: "ready" as const, revision: "r1", values: makeConfig() }),
        subscribe: () => () => {},
      }),
      handle: (contract: { name: string }, handler: (input: unknown, ctx: { paseo: PaseoApi }) => unknown) => {
        handlers.set(contract.name, handler);
      },
      addHook: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => {
        const list = hooks.get(name) ?? [];
        list.push(handler);
        hooks.set(name, list);
        return () => {
          const idx = list.indexOf(handler);
          if (idx >= 0) list.splice(idx, 1);
        };
      },
    } as unknown as PluginServerContext;

    const stopSettings = contributeSettings(mockServer);
    const stopRpc = contributeRpc(mockServer);

    // Settings RPCs work even before feature is enabled
    const status = await handlers.get(secretStatusRpc.name)!({}, { paseo: fake.paseo });
    assert.deepEqual(status, { hasApiKey: false, maskedKey: null });

    const saved = await handlers.get(secretSaveRpc.name)!({ apiKey: "sk-rpc-test-9999" }, { paseo: fake.paseo });
    assert.equal((saved as { hasApiKey: boolean }).hasApiKey, true);

    const paseoModels = await handlers.get(listPaseoModelsRpc.name)!({}, { paseo: fake.paseo });
    assert.equal((paseoModels as { models: unknown[] }).models.length, 1);

    const preview = await handlers.get(testNamingRpc.name)!(
      {
        config: makeConfig({ engine: "paseo", paseoModelMode: "fixed", paseoProviderModel: "pi/deepseek/deepseek-flash" }),
        sampleTranscript: "用户：你好\n助手：请问有什么可以帮您？",
      },
      { paseo: fake.paseo },
    );
    assert.equal((preview as { title: string }).title, "默认生成标题");

    // Business RPCs reject while disabled
    await assert.rejects(
      async () => handlers.get(renameAgentRpc.name)!({ agentId: "agent-rpc" }, { paseo: fake.paseo }),
      /未启用或已停止/,
    );
    await assert.rejects(
      async () => handlers.get(toggleAgentLockRpc.name)!({ agentId: "agent-rpc" }, { paseo: fake.paseo }),
      /未启用或已停止/,
    );

    // Enable feature -> business toggle-lock works and hooks are registered
    const stopServer = contributeServer(mockServer);
    assert.equal(hooks.get("agent.create.after")?.length, 1);
    assert.equal(hooks.get("agent.turn.before")?.length, 1);
    assert.equal(hooks.get("agent.turn.after")?.length, 1);

    const toggled = await handlers.get(toggleAgentLockRpc.name)!({ agentId: "agent-rpc" }, { paseo: fake.paseo });
    assert.deepEqual(toggled, { agentId: "agent-rpc", locked: true });

    // Cleanup feature -> hooks removed, business RPC rejects again
    await stopServer?.();
    assert.equal(hooks.get("agent.turn.after")?.length, 0);
    await assert.rejects(
      async () => handlers.get(toggleAgentLockRpc.name)!({ agentId: "agent-rpc" }, { paseo: fake.paseo }),
      /未启用或已停止/,
    );

    // Teardown settings -> settings RPC rejects
    await stopRpc?.();
    await stopSettings?.();
    await assert.rejects(
      async () => handlers.get(secretStatusRpc.name)!({}, { paseo: fake.paseo }),
      /已停止/,
    );
  } finally {
    if (previousHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previousHome;
    await rm(dir, { recursive: true, force: true });
  }
});
