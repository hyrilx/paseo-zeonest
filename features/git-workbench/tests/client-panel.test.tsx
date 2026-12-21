import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSubscriptionHandle,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import type { PluginClientStateSource, PluginSubscribe } from "@getpaseo/plugin/client/host";
import * as rpc from "../shared/contracts";

const require = createRequire(import.meta.url);
const compiled = await build({
  stdin: {
    contents: `
      export { default as contribute } from "./index";
      export { GitPanel } from "./panel.tsx";
      export { GitScreen } from "./screen.tsx";
      export { PluginRpcProvider, PluginWorkspaceLayoutProvider, PluginClientStateProvider } from "@getpaseo/plugin/client/host";
    `,
    resolveDir: new URL("../client", import.meta.url).pathname,
    loader: "tsx",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  external: ["react", "react/jsx-runtime", "zod"],
  plugins: [
    {
      name: "rn-ui-stub",
      setup(builder) {
        builder.onResolve({ filter: /^(react-native|@getpaseo\/plugin\/client\/ui|@getpaseo\/plugin\/client)$/ }, (args) => {
          if (args.importer && args.importer.includes("client-stub")) return null;
          return {
            path: args.path,
            namespace: args.path === "@getpaseo/plugin/client" ? "client-stub" : "rn-stub",
          };
        });
        builder.onLoad({ filter: /.*/, namespace: "client-stub" }, () => ({
          loader: "js",
          resolveDir: new URL("../../../node_modules/@getpaseo/plugin/dist/client", import.meta.url).pathname,
          contents: `
            export * from "./index.js";
            export function useActionScope() { return { name: "git-workbench" }; }
            export function useActionHandler() {}
          `,
        }));
        builder.onLoad({ filter: /.*/, namespace: "rn-stub" }, (args) => {
          if (args.path === "react-native") {
            return {
              loader: "js",
              contents: `
                import React from "react";
                const component = (name) => React.forwardRef((props, ref) => React.createElement(name, { ...props, ref }, props.children));
                export const View = component("View");
                export const Text = component("Text");
                export const Pressable = component("Pressable");
                export const TextInput = component("TextInput");
                export const Platform = { OS: "ios" };
                export const StyleSheet = { create: (s) => s, absoluteFillObject: {}, hairlineWidth: 1 };
                export const PanResponder = { create: () => ({ panHandlers: {} }) };
              `,
            };
          }
          return {
            loader: "js",
            contents: `
              import React from "react";
              const component = (name) => React.forwardRef((props, ref) => React.createElement(name, { ...props, ref }, props.children));
              export const Icon = component("Icon");
              export const Loading = component("Loading");
              const ModalBase = component("Modal");
              ModalBase.Content = component("ModalContent");
              export const Modal = ModalBase;
              export const ScrollView = component("ScrollView");
              export const SidebarRow = component("SidebarRow");
              export const TextInput = component("TextInput");
              export const copyText = async () => {};
              export const useToast = () => ({ show() {}, error() {} });
            `,
          };
        });
      },
    },
  ],
});

const loaded = {
  exports: {} as {
    contribute(client: PluginClientContext): () => void;
    GitPanel: React.ComponentType<PluginWorkspacePanelProps>;
    GitScreen: React.ComponentType<PluginScreenProps>;
    PluginRpcProvider: React.ComponentType<{
      children?: React.ReactNode;
      invoke(method: string, input: unknown): Promise<unknown>;
      subscribe: PluginSubscribe;
    }>;
    PluginWorkspaceLayoutProvider: React.ComponentType<{
      children?: React.ReactNode;
      source: { layout(id: string): unknown };
    }>;
    PluginClientStateProvider: React.ComponentType<{
      children?: React.ReactNode;
      source: PluginClientStateSource;
    }>;
  },
};
new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, loaded, loaded.exports);
const { contribute, GitPanel, GitScreen, PluginRpcProvider, PluginWorkspaceLayoutProvider, PluginClientStateProvider } = loaded.exports;

const fakeLayoutSource = {
  layout(workspaceId: string) {
    return {
      workspaceId,
      open() { return { tabId: "t1", paneId: "p1" }; },
      focus() {},
      close() {},
      move() { return { tabId: "t1", paneId: "p1" }; },
      closePane() {},
      explorer: { show() {}, hide() {}, toggle() {} },
      get() { return { panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: false } }; },
      subscribe() { return () => {}; },
    };
  },
};

const defaultClientStateSource = {
  subscribe: () => () => {},
  getWorkspace: () => null,
  getAgent: () => null,
  getProject: () => null,
  getTerminal: () => null,
  getSnapshot: () => ({ workspaces: [], agents: [], projects: [], terminals: [] }),
} as unknown as PluginClientStateSource;

function renderWithProviders(
  invoke: (method: string, input: unknown) => Promise<unknown>,
  props: PluginWorkspacePanelProps,
  stateSource: PluginClientStateSource = defaultClientStateSource,
  subscribe: PluginSubscribe = noopSubscribe,
) {
  return React.createElement(
    PluginClientStateProvider,
    { source: stateSource },
    React.createElement(
      PluginWorkspaceLayoutProvider,
      { source: fakeLayoutSource },
      React.createElement(
        PluginRpcProvider,
        { subscribe, invoke },
        React.createElement(GitPanel, props),
      ),
    ),
  );
}
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const theme: PluginWorkspacePanelProps["theme"] = {
  colors: {
    surface0: "#111",
    surface1: "#181818",
    surface2: "#222",
    border: "#333",
    foreground: "#fff",
    foregroundMuted: "#999",
    accent: "#3b82f6",
    accentForeground: "#fff",
    statusSuccess: "#10b981",
    statusWarning: "#f59e0b",
    statusDanger: "#ef4444",
  },
};

function makeProps(compact = false, onSetTitle?: (t: string | null) => void): PluginWorkspacePanelProps {
  return {
    workspaceId: "ws-git-1",
    params: {},
    revision: 1,
    context: "workspace",
    host: { id: "host-1", label: "Local" },
    layout: { compact, platform: "web" },
    theme,
    openScreen() {},
    tab: {
      id: "tab-git-1",
      setModified() {},
      setTitle(title) { onSetTitle?.(title); },
      state: undefined,
      setState() {},
    },
  };
}

function collectText(renderer: ReactTestRenderer): string {
  return renderer.root
    .findAllByType("Text" as unknown as React.ElementType)
    .map((node) => node.children.map((c) => (typeof c === "string" ? c : "")).join(""))
    .join(" ");
}

const noopSubscribe: PluginSubscribe = () =>
  Object.assign(() => {}, { ready: Promise.resolve() }) as unknown as PluginSubscriptionHandle;

const flush = () => new Promise((r) => setTimeout(r, 20));

test("client/index.ts registers workspace panel, sidebar screen, command center items, action, and cleans up", () => {
  const registered: string[] = [];
  const cleaned: string[] = [];
  const client = {
    addWorkspacePanel(spec: { id: string }) {
      registered.push(`panel:${spec.id}`);
      return () => cleaned.push(`panel:${spec.id}`);
    },
    addScreen(spec: { id: string }) {
      registered.push(`screen:${spec.id}`);
      return () => cleaned.push(`screen:${spec.id}`);
    },
    addSidebarHeaderItem(spec: { id: string }) {
      registered.push(`sidebar:${spec.id}`);
      return () => cleaned.push(`sidebar:${spec.id}`);
    },
    addCommandCenterItem(spec: { id: string }) {
      registered.push(`cmd:${spec.id}`);
      return () => cleaned.push(`cmd:${spec.id}`);
    },
    addAction(spec: { id: string }) {
      registered.push(`action:${spec.id}`);
      return () => cleaned.push(`action:${spec.id}`);
    },
  } as unknown as PluginClientContext;

  const stop = contribute(client);
  assert.deepEqual(registered, [
    "panel:git-workbench",
    "screen:git-workbench-screen",
    "sidebar:git-workbench-sidebar",
    "cmd:git-workbench-open",
    "cmd:git-workbench-open-screen",
    "action:git-workbench-refresh",
  ]);
  stop();
  assert.deepEqual(cleaned, [
    "action:git-workbench-refresh",
    "cmd:git-workbench-open-screen",
    "cmd:git-workbench-open",
    "sidebar:git-workbench-sidebar",
    "screen:git-workbench-screen",
    "panel:git-workbench",
  ]);
});

test("GitPanel renders non-git initialization view cleanly", async () => {
  const calls: string[] = [];
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      renderWithProviders(async (method) => {
        calls.push(method);
        if (method === rpc.statusRpc.name) {
          return {
            isGitRepo: false,
            detached: false,
            unborn: false,
            ahead: 0,
            behind: 0,
            operationState: "none",
            staged: [],
            unstaged: [],
            untracked: [],
            conflicted: [],
            remotes: [],
          } satisfies rpc.RepoStatus;
        }
        return { message: "ok" };
      }, makeProps(false)),
    );
    await flush();
  });

  const text = collectText(renderer);
  assert.match(text, /尚未初始化 Git 仓库/);
  assert.match(text, /初始化 Git 仓库/);
  assert.ok(calls.includes(rpc.statusRpc.name));
  act(() => renderer.unmount());
});

test("GitPanel renders changes, side-by-side diff, commit graph, and supports commit flow", async () => {
  const titles: Array<string | null> = [];
  const committed: unknown[] = [];

  const sampleStatus: rpc.RepoStatus = {
    isGitRepo: true,
    repoRoot: "/tmp/demo",
    branch: "feature/git-ui",
    headOid: "abcdef123456",
    detached: false,
    unborn: false,
    upstream: "origin/feature/git-ui",
    ahead: 2,
    behind: 1,
    operationState: "none",
    staged: [],
    unstaged: [{ path: "src/app.ts", status: "modified", code: "M", additions: 2, deletions: 1 }],
    untracked: [{ path: "notes.md", status: "untracked", code: "?" }],
    conflicted: [],
    remotes: ["origin"],
    lastCommitSubject: "feat: previous",
  };

  const sampleDiff: rpc.DiffResult = {
    path: "src/app.ts",
    raw: [
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1,2 +1,3 @@",
      "-const a = 1;",
      "+const a = 2;",
      "+const b = 3;",
      " export default a;",
    ].join("\n"),
    binary: false,
    truncated: false,
    additions: 2,
    deletions: 1,
  };

  const sampleCommit: rpc.CommitItem = {
    hash: "abcdef1234567890",
    shortHash: "abcdef1",
    parents: [],
    authorName: "hyrilx",
    authorEmail: "hyrilx@example.com",
    authorDate: Date.now() - 120_000,
    subject: "feat: bootstrap git workbench",
    body: "Detailed line 1\nDetailed line 2\nDetailed line 3",
    refs: [{ name: "feature/git-ui", kind: "head" }],
  };

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      renderWithProviders(async (method, input) => {
        if (method === rpc.statusRpc.name) return sampleStatus;
        if (method === rpc.branchesRpc.name) {
          return {
            local: [
              {
                name: "feature/git-ui",
                fullName: "refs/heads/feature/git-ui",
                kind: "local",
                current: true,
                oid: sampleCommit.hash,
                shortOid: sampleCommit.shortHash,
                subject: sampleCommit.subject,
                authorDate: sampleCommit.authorDate,
              },
            ],
            remote: [],
            tags: [],
          } satisfies rpc.BranchList;
        }
        if (method === rpc.stashesRpc.name) return { stashes: [] };
        if (method === rpc.consoleLogRpc.name) {
          return {
            entries: [
              {
                id: "cmd-1",
                timestamp: Date.now() - 5000,
                command: "git add -- src/app.ts",
                exitCode: 0,
                durationMs: 12,
                stdout: "",
                stderr: "",
                ok: true,
              },
            ],
          } satisfies rpc.GitConsoleLogResult;
        }
        if (method === rpc.logRpc.name) return { commits: [sampleCommit], hasMore: false };
        if (method === rpc.diffRpc.name) return sampleDiff;
        if (method === rpc.commitDetailRpc.name) {
          return {
            commit: sampleCommit,
            files: [{ path: "src/app.ts", status: "added", code: "A", additions: 2, deletions: 0 }],
            diff: sampleDiff,
          } satisfies rpc.CommitDetailResult;
        }
        if (method === rpc.commitRpc.name) {
          committed.push(input);
          return { hash: "9999999", message: "已提交 9999999" };
        }
        return { message: "ok" };
      }, makeProps(false, (t) => titles.push(t))),
    );
    await flush();
  });

  const text = collectText(renderer);
  assert.match(text, /feature\/git-ui/);
  assert.match(text, /app\.ts/);
  assert.match(text, /暂存块/);
  assert.match(text, /回退块/);
  assert.match(text, /提交图/);
  assert.match(text, /控制台/);
  assert.match(text, /feat: bootstrap git workbench/);
  assert.equal(titles.at(-1), "Git · feature/git-ui (2)");

  // Multi-select checkbox shows batch bar
  const checkBox = renderer.root.find((node) => node.props?.accessibilityLabel === "多选 src/app.ts");
  await act(async () => {
    checkBox.props.onPress({ stopPropagation() {} });
    await flush();
  });
  assert.match(collectText(renderer), /已选 1 项/);
  assert.match(collectText(renderer), /暂存所选/);

  // Switch bottom dock to Console tab
  const findTab = (label: string) =>
    renderer.root.find(
      (node) =>
        node.props?.accessibilityRole === "tab" &&
        node.findAllByType("Text" as unknown as React.ElementType).some((t) => t.children.join("") === label),
    );
  const consoleTab = findTab("控制台");
  await act(async () => {
    consoleTab.props.onPress();
    await flush();
  });
  assert.match(collectText(renderer), /git add -- src\/app\.ts/);

  // Switch back to Commit Graph tab
  const graphTab = findTab("提交图");
  await act(async () => {
    graphTab.props.onPress();
    await flush();
  });

  // Type commit message, toggle Skip Hook, and press Commit
  const skipHookChips = renderer.root.findAll((node) => node.props?.accessibilityLabel === "跳过 Hook");
  assert.ok(skipHookChips.length >= 1);
  await act(async () => {
    skipHookChips[0]!.props.onPress();
    await flush();
  });
  const msgInput = renderer.root.find((node) => node.props?.accessibilityLabel === "提交说明");
  await act(async () => {
    msgInput.props.onChangeText("feat: ship git panel");
    await flush();
  });
  const commitBtn = renderer.root.find((node) => node.props?.accessibilityLabel === "提交");
  await act(async () => {
    commitBtn.props.onPress();
    await flush();
  });
  assert.equal(committed.length, 1);
  assert.equal((committed[0] as { noVerify?: boolean }).noVerify, true);

  // Click commit row to inspect commit details (collapsible long body + vertical file tree)
  const commitRow = renderer.root.find((node) =>
    typeof node.props?.accessibilityLabel === "string" &&
    node.props.accessibilityLabel.includes("提交 abcdef1"),
  );
  await act(async () => {
    commitRow.props.onPress();
    await flush();
  });
  const afterInspect = collectText(renderer);
  assert.match(afterInspect, /Cherry-Pick/);
  assert.match(afterInspect, /重置到此/);
  assert.match(afterInspect, /展开说明/);
  assert.match(afterInspect, /变更文件/);

  // Verify both vertical sidebar resize handles are rendered on wide desktop
  const sidebarResizer = renderer.root.find((node) => node.props?.accessibilityLabel === "调整工作区侧边栏宽度");
  const commitFilesResizer = renderer.root.find((node) => node.props?.accessibilityLabel === "调整提交变更文件栏宽度");
  assert.ok(sidebarResizer);
  assert.ok(commitFilesResizer);

  act(() => renderer.unmount());
});

test("GitPanel compact layout exposes 5 area tabs", async () => {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      renderWithProviders(async (method) => {
        if (method === rpc.statusRpc.name) {
          return {
            isGitRepo: true,
            repoRoot: "/tmp/demo",
            branch: "main",
            headOid: "1111111",
            detached: false,
            unborn: false,
            ahead: 0,
            behind: 0,
            operationState: "none",
            staged: [],
            unstaged: [],
            untracked: [],
            conflicted: [],
            remotes: [],
          } satisfies rpc.RepoStatus;
        }
        if (method === rpc.branchesRpc.name) return { local: [], remote: [], tags: [] };
        if (method === rpc.stashesRpc.name) return { stashes: [] };
        if (method === rpc.consoleLogRpc.name) return { entries: [] };
        if (method === rpc.logRpc.name) return { commits: [], hasMore: false };
        return { message: "ok" };
      }, makeProps(true)),
    );
    await flush();
  });

  const text = collectText(renderer);
  assert.match(text, /变更/);
  assert.match(text, /Diff/);
  assert.match(text, /分支/);
  assert.match(text, /暂存/);
  assert.match(text, /提交图/);
  assert.match(text, /工作区很干净/);
  act(() => renderer.unmount());
});

test("GitPanel scopes working-tree mutations and decouples log filter typing from full refresh", async () => {
  const methodCounts = new Map<string, number>();
  const bump = (m: string) => methodCounts.set(m, (methodCounts.get(m) ?? 0) + 1);

  const manyUnstaged: rpc.FileChange[] = Array.from({ length: 145 }, (_, i) => ({
    path: `src/pkg/file-${String(i).padStart(3, "0")}.ts`,
    status: "modified" as const,
    code: "M",
  }));

  const sampleStatus: rpc.RepoStatus = {
    isGitRepo: true,
    repoRoot: "/tmp/large-repo",
    branch: "main",
    headOid: "abcdef1234567890abcdef1234567890abcdef12",
    detached: false,
    unborn: false,
    ahead: 0,
    behind: 0,
    operationState: "none",
    staged: [],
    unstaged: manyUnstaged,
    untracked: [],
    conflicted: [],
    remotes: ["origin"],
    lastCommitSubject: "chore: bulk update",
  };

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      renderWithProviders(async (method) => {
        bump(method);
        if (method === rpc.statusRpc.name) return sampleStatus;
        if (method === rpc.branchesRpc.name) return { local: [], remote: [], tags: [] };
        if (method === rpc.stashesRpc.name) return { stashes: [] };
        if (method === rpc.consoleLogRpc.name) return { entries: [] };
        if (method === rpc.logRpc.name) return { commits: [], hasMore: false };
        if (method === rpc.diffRpc.name) {
          return { path: manyUnstaged[0]!.path, raw: "", binary: false, truncated: false, additions: 0, deletions: 0 };
        }
        return { message: "已暂存" };
      }, makeProps(false)),
    );
    await flush();
  });

  // Initial progressive cap should show "显示更多（还有 25 个文件）" instead of mounting all 145 rows
  assert.match(collectText(renderer), /显示更多（还有 25 个文件）/);

  const beforeFilter = {
    status: methodCounts.get(rpc.statusRpc.name) ?? 0,
    branches: methodCounts.get(rpc.branchesRpc.name) ?? 0,
    stashes: methodCounts.get(rpc.stashesRpc.name) ?? 0,
    log: methodCounts.get(rpc.logRpc.name) ?? 0,
  };

  // Typing in Commit Graph search must ONLY reload log (debounced), NEVER status/branches/stashes
  const logSearchInput = renderer.root.find((node) => node.props?.accessibilityLabel === "筛选提交说明");
  await act(async () => {
    logSearchInput.props.onChangeText("perf");
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 320));
  });

  assert.equal(methodCounts.get(rpc.statusRpc.name), beforeFilter.status);
  assert.equal(methodCounts.get(rpc.branchesRpc.name), beforeFilter.branches);
  assert.equal(methodCounts.get(rpc.stashesRpc.name), beforeFilter.stashes);
  assert.equal(methodCounts.get(rpc.logRpc.name), beforeFilter.log + 1);

  // Staging a file must ONLY refresh status + diff + console, NEVER branches/stashes/log
  const stageBtn = renderer.root.find((node) => node.props?.accessibilityLabel === `暂存 ${manyUnstaged[0]!.path}`);
  await act(async () => {
    stageBtn.props.onPress();
    await flush();
  });

  assert.equal(methodCounts.get(rpc.statusRpc.name), beforeFilter.status + 1);
  assert.equal(methodCounts.get(rpc.branchesRpc.name), beforeFilter.branches);
  assert.equal(methodCounts.get(rpc.stashesRpc.name), beforeFilter.stashes);
  assert.equal(methodCounts.get(rpc.logRpc.name), beforeFilter.log + 1);

  act(() => renderer.unmount());
});

test("GitScreen selects project/system directories without WorkspaceLayoutProvider, keeps selector on non-git dirs, and restores last path", async () => {
  let savedDirectory: string | undefined;
  const statusCalls: Array<{ workspaceId?: string; directory?: string }> = [];

  const invoke = async (method: string, input: unknown) => {
    if (method === rpc.directoryStateRpc.name) {
      return {
        lastDirectory: savedDirectory,
        lastDirectoryValid: Boolean(savedDirectory),
        homePath: "/Users/dev",
        recentDirectories: savedDirectory ? [{ path: savedDirectory, name: savedDirectory.split("/").pop()!, exists: true, isGitRepo: savedDirectory.includes("repo") }] : [],
        projects: [
          { path: "/Users/dev/demo-repo", name: "demo-repo", kind: "project", projectKind: "git", exists: true, isGitRepo: true },
          { path: "/Users/dev/plain-dir", name: "plain-dir", kind: "project", projectKind: "non_git", exists: true, isGitRepo: false },
        ],
      } satisfies rpc.DirectoryStateResult;
    }
    if (method === rpc.selectDirectoryRpc.name) {
      const dir = (input as { directory: string }).directory;
      savedDirectory = dir;
      return {
        directory: dir,
        name: dir.split("/").pop()!,
        recentDirectories: [{ path: dir, name: dir.split("/").pop()!, exists: true, isGitRepo: dir.includes("repo") }],
      } satisfies rpc.SelectDirectoryResult;
    }
    if (method === rpc.browseDirectoryRpc.name) {
      return {
        currentPath: "/Users/dev/plain-dir",
        parentPath: "/Users/dev",
        homePath: "/Users/dev",
        breadcrumbs: [
          { name: "/", path: "/" },
          { name: "Users", path: "/Users" },
          { name: "dev", path: "/Users/dev" },
          { name: "plain-dir", path: "/Users/dev/plain-dir" },
        ],
        entries: [],
        truncated: false,
      } satisfies rpc.BrowseDirectoryResult;
    }
    if (method === rpc.statusRpc.name) {
      const scope = input as { workspaceId?: string; directory?: string };
      statusCalls.push(scope);
      const isRepo = scope.directory === "/Users/dev/demo-repo";
      return {
        isGitRepo: isRepo,
        repoRoot: isRepo ? scope.directory : undefined,
        branch: isRepo ? "main" : undefined,
        headOid: isRepo ? "abcdef1234567" : undefined,
        detached: false,
        unborn: false,
        ahead: 0,
        behind: 0,
        operationState: "none",
        staged: [],
        unstaged: [],
        untracked: [],
        conflicted: [],
        remotes: isRepo ? ["origin"] : [],
      } satisfies rpc.RepoStatus;
    }
    if (method === rpc.branchesRpc.name) return { local: [], remote: [], tags: [] };
    if (method === rpc.stashesRpc.name) return { stashes: [] };
    if (method === rpc.consoleLogRpc.name) return { entries: [] };
    if (method === rpc.logRpc.name) return { commits: [], hasMore: false };
    return { message: "ok" };
  };

  const screenProps: PluginScreenProps = {
    host: { id: "host-git-screen-1", label: "Local" },
    layout: { compact: false, platform: "web" },
    theme,
    params: {},
    openScreen() {},
  };

  // Notice: NO PluginWorkspaceLayoutProvider mounted — GitScreen must work standalone!
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      React.createElement(
        PluginRpcProvider,
        { subscribe: noopSubscribe, invoke },
        React.createElement(GitScreen, screenProps),
      ),
    );
    await flush();
  });

  // First visit renders landing selection with existing projects
  assert.match(collectText(renderer), /demo-repo/);
  assert.match(collectText(renderer), /浏览系统路径/);

  // Click non-git project directory: directory selector must stay visible above non-git card
  const plainBtn = renderer.root.findAll(
    (node) => typeof node.type === "string" && (node.type as string) === "Pressable" && node.findAll((c) => c.children.includes("plain-dir")).length > 0,
  )[0]!;
  await act(async () => {
    plainBtn.props.onPress();
    await flush();
  });

  assert.equal(savedDirectory, "/Users/dev/plain-dir");
  assert.match(collectText(renderer), /当前目录尚未初始化 Git 仓库/);
  const switchPill = renderer.root.find(
    (node) => typeof node.props?.accessibilityLabel === "string" && node.props.accessibilityLabel.includes("点击切换目录"),
  );
  assert.ok(switchPill, "directory selector pill must stay accessible in non-git directory state");

  // Open picker and switch to demo-repo
  await act(async () => {
    switchPill.props.onPress();
    await flush();
  });
  const repoBtn = renderer.root.find((node) => node.props?.accessibilityLabel === "选择项目目录 demo-repo");
  await act(async () => {
    repoBtn.props.onPress();
    await flush();
  });
  assert.equal(savedDirectory, "/Users/dev/demo-repo");
  assert.ok(statusCalls.some((c) => c.directory === "/Users/dev/demo-repo" && !c.workspaceId));
  assert.match(collectText(renderer), /main/);
  act(() => renderer.unmount());

  // Re-entry with persisted lastDirectory restores /Users/dev/demo-repo automatically
  await act(async () => {
    renderer = create(
      React.createElement(
        PluginRpcProvider,
        { subscribe: noopSubscribe, invoke },
        React.createElement(GitScreen, { ...screenProps, host: { id: "host-git-screen-2", label: "Local" } }),
      ),
    );
    await flush();
  });
  assert.match(collectText(renderer), /demo-repo/);
  assert.match(collectText(renderer), /main/);
  act(() => renderer.unmount());
});

test("GitPanel passes directory fallback only for active projectless workspaces, preserves workspace non-git wording, and recovers on hydration", async () => {
  const workspaces = new Map<string, Record<string, unknown>>([
    ["ws-proj", { id: "ws-proj", project: { id: "p1", hostId: "h1" }, projectId: "p1", directory: "/repo/proj", archivingAt: null }],
    ["ws-arch", { id: "ws-arch", project: null, projectId: null, directory: "/tmp/arch", archivingAt: "2026-12-21T00:00:00.000Z" }],
  ]);
  const listeners = new Set<() => void>();
  const stateSource = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getWorkspace: (id: string) => workspaces.get(id) ?? null,
    getAgent: () => null,
    getProject: () => null,
    getTerminal: () => null,
    getSnapshot: () => ({ workspaces: [], agents: [], projects: [], terminals: [] }),
  } as unknown as PluginClientStateSource;

  const statusScopes: Array<{ workspaceId?: string; directory?: string }> = [];
  const watchScopes: Array<{ workspaceId?: string; directory?: string }> = [];
  let latestWatchObserver: { event: (ev: rpc.RepoWatchEvent) => void } | undefined;
  const subscribe: PluginSubscribe = (_method, input, observer) => {
    watchScopes.push(input as { workspaceId?: string; directory?: string });
    latestWatchObserver = observer as { event: (ev: rpc.RepoWatchEvent) => void };
    return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }) as unknown as PluginSubscriptionHandle;
  };
  const invoke = async (method: string, input: unknown) => {
    if (method === rpc.statusRpc.name) {
      const scope = input as { workspaceId?: string; directory?: string };
      statusScopes.push(scope);
      if (scope.workspaceId === "ws-managed" && !scope.directory) {
        throw new Error("当前宿主找不到可用的工作区");
      }
      return {
        isGitRepo: false,
        detached: false,
        unborn: false,
        ahead: 0,
        behind: 0,
        operationState: "none",
        staged: [],
        unstaged: [],
        untracked: [],
        conflicted: [],
        remotes: [],
      } satisfies rpc.RepoStatus;
    }
    return {};
  };

  let renderer!: ReactTestRenderer;
  // Project-owned and archiving workspaces must NOT pass directory
  await act(async () => {
    renderer = create(renderWithProviders(invoke, { ...makeProps(), workspaceId: "ws-proj" }, stateSource, subscribe));
    await flush();
  });
  assert.deepEqual(statusScopes[0], { workspaceId: "ws-proj" });
  act(() => renderer.unmount());

  await act(async () => {
    renderer = create(renderWithProviders(invoke, { ...makeProps(), workspaceId: "ws-arch" }, stateSource, subscribe));
    await flush();
  });
  assert.deepEqual(statusScopes[1], { workspaceId: "ws-arch" });
  act(() => renderer.unmount());

  // Projectless workspace hydrates after mount, recovers cleanly, and keeps workspace non-git copy
  await act(async () => {
    renderer = create(renderWithProviders(invoke, { ...makeProps(), workspaceId: "ws-managed" }, stateSource, subscribe));
    await flush();
  });
  assert.match(collectText(renderer), /当前宿主找不到可用的工作区/);

  await act(async () => {
    workspaces.set("ws-managed", {
      id: "ws-managed",
      project: null,
      projectId: null,
      directory: "/tmp/managed-git ",
      archivingAt: null,
    });
    for (const listener of listeners) listener();
    await flush();
  });

  assert.ok(
    statusScopes.some((s) => s.workspaceId === "ws-managed" && s.directory === "/tmp/managed-git "),
    "GitPanel must re-fetch status with projectless fallback directory",
  );
  assert.ok(
    watchScopes.some((s) => s.workspaceId === "ws-managed" && s.directory === "/tmp/managed-git "),
    "RepoWatcher must re-subscribe with projectless fallback directory",
  );
  assert.match(collectText(renderer), /当前工作区尚未初始化 Git 仓库/);
  assert.doesNotMatch(collectText(renderer), /当前宿主找不到可用的工作区/);

  // Queue a 220ms debounced watch refresh, then archive the workspace before the timer fires:
  // stale debounced closure must be cancelled and must NOT query with the old fallback directory.
  const callsBeforeArchive = statusScopes.length;
  await act(async () => {
    latestWatchObserver?.event({ kind: "changed", seq: 1, reason: "fs-worktree" });
    workspaces.set("ws-managed", {
      id: "ws-managed",
      project: null,
      projectId: null,
      directory: "/tmp/managed-git ",
      archivingAt: "2026-12-21T00:00:00.000Z",
    });
    for (const listener of listeners) listener();
    await new Promise((r) => setTimeout(r, 320));
  });
  const postArchiveScopes = statusScopes.slice(callsBeforeArchive);
  assert.ok(postArchiveScopes.length >= 1, "archiving transition must trigger a fresh status query without directory");
  assert.ok(
    postArchiveScopes.every((s) => s.workspaceId === "ws-managed" && s.directory === undefined),
    "no post-archive status query may carry the stale fallback directory",
  );
  assert.match(collectText(renderer), /当前宿主找不到可用的工作区/);
  assert.doesNotMatch(collectText(renderer), /当前工作区尚未初始化 Git 仓库/);
  act(() => renderer.unmount());

  // In-flight initial status request must NOT trigger log/branches/stashes/console with stale directory after archiving remount
  workspaces.set("ws-inflight", {
    id: "ws-inflight",
    project: null,
    projectId: null,
    directory: "/tmp/inflight-managed",
    archivingAt: null,
  });
  let resolveInflightStatus!: (st: rpc.RepoStatus) => void;
  const followUpCalls: Array<{ method: string; input: unknown }> = [];
  const inflightInvoke = async (method: string, input: unknown) => {
    const scope = input as { workspaceId?: string; directory?: string };
    if (method === rpc.statusRpc.name) {
      if (scope.directory === "/tmp/inflight-managed") {
        return new Promise<rpc.RepoStatus>((resolve) => {
          resolveInflightStatus = resolve;
        });
      }
      throw new Error("当前宿主找不到可用的工作区");
    }
    followUpCalls.push({ method, input });
    return {};
  };

  await act(async () => {
    renderer = create(renderWithProviders(inflightInvoke, { ...makeProps(), workspaceId: "ws-inflight" }, stateSource, subscribe));
    await flush();
  });
  assert.ok(resolveInflightStatus, "initial statusRpc with fallback directory must be in flight");

  // Archive workspace while initial statusRpc is still pending, then resolve stale status with isGitRepo: true
  await act(async () => {
    workspaces.set("ws-inflight", {
      id: "ws-inflight",
      project: null,
      projectId: null,
      directory: "/tmp/inflight-managed",
      archivingAt: "2026-12-21T00:00:00.000Z",
    });
    for (const listener of listeners) listener();
    await flush();
    resolveInflightStatus({
      isGitRepo: true,
      repoRoot: "/tmp/inflight-managed",
      branch: "main",
      detached: false,
      unborn: false,
      ahead: 0,
      behind: 0,
      operationState: "none",
      staged: [],
      unstaged: [],
      untracked: [],
      conflicted: [],
      remotes: [],
    });
    await flush();
  });

  const staleFollowUps = followUpCalls.filter(
    (c) => (c.input as { directory?: string }).directory === "/tmp/inflight-managed",
  );
  assert.deepEqual(
    staleFollowUps,
    [],
    "stale in-flight status resolution after archive remount must NOT fire log/branches/stashes/console with old fallback directory",
  );
  act(() => renderer.unmount());

  // Same-scope fs-worktree event preempting a pending initial status request must still initialize
  // log, branches, stashes, and console once status resolves as a Git repo.
  workspaces.set("ws-preempt", {
    id: "ws-preempt",
    project: null,
    projectId: null,
    directory: "/tmp/preempt-managed",
    archivingAt: null,
  });
  let resolveFirstStatus!: (st: rpc.RepoStatus) => void;
  let statusCallCount = 0;
  const preemptMethods = new Set<string>();
  const readyRepoStatus: rpc.RepoStatus = {
    isGitRepo: true,
    repoRoot: "/tmp/preempt-managed",
    branch: "main",
    detached: false,
    unborn: false,
    ahead: 0,
    behind: 0,
    operationState: "none",
    staged: [],
    unstaged: [],
    untracked: [],
    conflicted: [],
    remotes: [],
  };
  const preemptInvoke = async (method: string) => {
    if (method === rpc.statusRpc.name) {
      statusCallCount++;
      if (statusCallCount === 1) {
        return new Promise<rpc.RepoStatus>((resolve) => {
          resolveFirstStatus = resolve;
        });
      }
      return readyRepoStatus;
    }
    preemptMethods.add(method);
    if (method === rpc.branchesRpc.name) return { current: "main", local: [], remote: [], tags: [] };
    if (method === rpc.logRpc.name) return { commits: [], hasMore: false };
    if (method === rpc.stashesRpc.name) return { stashes: [] };
    if (method === rpc.consoleLogRpc.name) return { entries: [] };
    return {};
  };

  await act(async () => {
    renderer = create(renderWithProviders(preemptInvoke, { ...makeProps(), workspaceId: "ws-preempt" }, stateSource, subscribe));
    await flush();
  });
  assert.ok(resolveFirstStatus, "first statusRpc call must be pending");

  await act(async () => {
    latestWatchObserver?.event({ kind: "changed", seq: 1, reason: "fs-worktree" });
    await new Promise((r) => setTimeout(r, 300));
    resolveFirstStatus(readyRepoStatus);
    await flush();
  });

  assert.equal(statusCallCount, 2, "debounced watch event should preempt initial status");
  assert.ok(preemptMethods.has(rpc.logRpc.name), "logRpc must initialize after watch preemption");
  assert.ok(preemptMethods.has(rpc.branchesRpc.name), "branchesRpc must initialize after watch preemption");
  assert.ok(preemptMethods.has(rpc.stashesRpc.name), "stashesRpc must initialize after watch preemption");
  assert.ok(preemptMethods.has(rpc.consoleLogRpc.name), "consoleLogRpc must initialize after watch preemption");
  act(() => renderer.unmount());
});
