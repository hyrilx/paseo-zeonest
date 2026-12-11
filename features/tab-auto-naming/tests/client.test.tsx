import assert from "node:assert/strict";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { projectRoot } from "../../../tools/features.mjs";
import {
  discoverHttpModelsRpc,
  listPaseoModelsRpc,
  renameAgentRpc,
  secretSaveRpc,
  secretStatusRpc,
  testNamingRpc,
  toggleAgentLockRpc,
} from "../shared/contracts";
import { preferences } from "../shared/settings";
import contributeClient from "../client/index";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("client entry registers commands and /rename slash command, invokes RPCs, rolls back on failure and cleans up idempotently", async () => {
  const registeredCommands: Array<{ id: string; context: string; onSelect: (ctx: Record<string, unknown>) => unknown }> = [];
  const registeredSlashes: Array<{ name: string; context: string; onSubmit: (ctx: Record<string, unknown>) => unknown }> = [];
  const cleanups: string[] = [];

  const mockClient = {
    addCommandCenterItem: (item: { id: string; context: string; onSelect: (ctx: Record<string, unknown>) => unknown }) => {
      registeredCommands.push(item);
      return () => cleanups.push(`cmd:${item.id}`);
    },
    addSlashCommand: (item: { name: string; context: string; onSubmit: (ctx: Record<string, unknown>) => unknown }) => {
      registeredSlashes.push(item);
      return () => cleanups.push(`slash:${item.name}`);
    },
  } as unknown as PluginClientContext;

  const stop = contributeClient(mockClient);
  assert.deepEqual(
    registeredCommands.map((item) => item.id),
    ["tab-auto-naming-settings", "tab-auto-naming-rename", "tab-auto-naming-toggle-lock"],
  );
  assert.deepEqual(registeredSlashes.map((item) => item.name), ["rename"]);

  const openedSettings: string[] = [];
  await registeredCommands[0]!.onSelect({ openSettings: (id: string) => openedSettings.push(id) });
  assert.deepEqual(openedSettings, ["tab-auto-naming-settings"]);

  const rpcCalls: Array<{ name: string; input: unknown }> = [];
  const fakeRpc = async (contract: { name: string }, input: unknown) => {
    rpcCalls.push({ name: contract.name, input });
    if (contract.name === renameAgentRpc.name) {
      return { agentId: "ag-1", title: "新标题", previousTitle: "旧标题", changed: true, skippedReason: null };
    }
    return { agentId: "ag-1", locked: true };
  };

  await registeredCommands[1]!.onSelect({ rpc: fakeRpc, agent: { id: "ag-1" } });
  await registeredCommands[2]!.onSelect({ rpc: fakeRpc, agent: { id: "ag-1" } });
  await registeredSlashes[0]!.onSubmit({ rpc: fakeRpc, agent: { id: "ag-1" }, args: "  突出排查结果  " });

  assert.deepEqual(rpcCalls, [
    { name: renameAgentRpc.name, input: { agentId: "ag-1", force: true } },
    { name: toggleAgentLockRpc.name, input: { agentId: "ag-1" } },
    { name: renameAgentRpc.name, input: { agentId: "ag-1", extraInstruction: "突出排查结果", force: true } },
  ]);

  stop?.();
  stop?.();
  assert.deepEqual(cleanups, [
    "slash:rename",
    "cmd:tab-auto-naming-toggle-lock",
    "cmd:tab-auto-naming-rename",
    "cmd:tab-auto-naming-settings",
  ]);

  // Rollback on partial failure
  const rolledBack: string[] = [];
  const failingClient = {
    addCommandCenterItem: (item: { id: string }) => () => rolledBack.push(item.id),
    addSlashCommand: () => {
      throw new Error("slash failed");
    },
  } as unknown as PluginClientContext;
  assert.throws(() => contributeClient(failingClient), /slash failed/);
  assert.deepEqual(rolledBack, [
    "tab-auto-naming-toggle-lock",
    "tab-auto-naming-rename",
    "tab-auto-naming-settings",
  ]);
});

async function settingsUiFixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(path.join(tmpdir(), "zeonest-tab-naming-ui-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(path.join(projectRoot, "kit"), path.join(root, "kit"), { recursive: true });
  await cp(path.join(projectRoot, "features", "tab-auto-naming"), path.join(root, "features", "tab-auto-naming"), { recursive: true });
  await symlink(path.join(projectRoot, "node_modules"), path.join(root, "node_modules"), "dir");

  const outfile = path.join(root, "ui-test.mjs");
  await build({
    absWorkingDir: root,
    stdin: {
      contents: `
export { default as settingsScreen } from "./features/tab-auto-naming/client/settings.tsx";
export { TabAutoNamingSettings } from "./features/tab-auto-naming/client/ui/tab-auto-naming-settings.tsx";
export { setSettingsState, setRpcResponder, getToasts } from "@getpaseo/plugin/client";
`,
      resolveDir: root,
      loader: "ts",
    },
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    jsx: "automatic",
    logLevel: "silent",
    plugins: [{
      name: "tab-naming-ui-host",
      setup(builder) {
        builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ }, ({ path: p }) => ({
          path: p,
          namespace: "ui-host",
        }));
        builder.onLoad({ filter: /.*/, namespace: "ui-host" }, ({ path: p }) => {
          if (p === "@getpaseo/plugin/client") {
            return {
              resolveDir: root,
              loader: "js",
              contents: `
import { useCallback, useSyncExternalStore } from "react";
let state;
const listeners = new Set();
let responder = async () => ({});
const toasts = [];
export function setSettingsState(next) { state = next; for (const l of listeners) l(); }
export function setRpcResponder(fn) { responder = fn; }
export function getToasts() { return toasts; }
export function useSettings() {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => state,
    () => state,
  );
}
export function useRpc(contract) {
  return useCallback((input) => responder(contract.name, input), [contract.name]);
}
`,
            };
          }
          if (p === "react-native") {
            return {
              resolveDir: root,
              loader: "js",
              contents: `
export const View = "View";
export const Text = "Text";
export const Pressable = "Pressable";
export const TextInput = "TextInput";
`,
            };
          }
          return {
            resolveDir: root,
            loader: "js",
            contents: `
export const Icon = "Icon";
export const SettingsSection = "SettingsSection";
export const SettingsCard = "SettingsCard";
export const SettingsRow = "SettingsRow";
export const SettingsSwitch = "SettingsSwitch";
export const SettingsSelect = "SettingsSelect";
export const SettingsInput = "SettingsInput";
export const SettingsAction = "SettingsAction";
export const TextInput = "TextInput";
export function useToast() {
  return { show() {}, error() {} };
}
`,
          };
        });
      },
    }],
  });

  return import(pathToFileURL(outfile).href);
}

const colors = Object.fromEntries([
  "surface0", "surface1", "surface2", "border", "foreground", "foregroundMuted",
  "accent", "accentForeground", "statusSuccess", "statusWarning", "statusDanger",
].map((key) => [key, `theme-${key}`]));
const theme = { colors };

function textContent(renderer: ReactTestRenderer): string {
  return renderer.root.findAllByType("Text" as React.ElementType)
    .map((node) => node.children.map((child) => (typeof child === "string" ? child : "")).join(""))
    .join(" ");
}

test("TabAutoNamingSettings renders dual-engine sections, validates HTTP fields, manages API key independently and runs test preview", async (t) => {
  const ui = await settingsUiFixture(t);
  assert.equal(ui.settingsScreen.id, "tab-auto-naming-settings");

  const savedRecords: Array<{ engine?: string; httpModel?: string }> = [];
  let saveShouldSucceed = true;
  const defaults = preferences.schema.parse({});

  const rpcLog: Array<{ name: string; input: unknown }> = [];
  ui.setRpcResponder(async (name: string, input: unknown) => {
    rpcLog.push({ name, input });
    if (name === secretStatusRpc.name) return { hasApiKey: false, maskedKey: null };
    if (name === secretSaveRpc.name) {
      const key = String((input as { apiKey?: string }).apiKey ?? "").trim();
      return key ? { hasApiKey: true, maskedKey: "sk-t••••9999" } : { hasApiKey: false, maskedKey: null };
    }
    if (name === listPaseoModelsRpc.name) {
      return {
        models: [
          {
            value: "pi/deepseek/deepseek-flash",
            label: "DeepSeek Flash",
            provider: "pi",
            providerLabel: "Pi",
            modelId: "deepseek/deepseek-flash",
            thinkingOptions: [{ id: "off", label: "Off" }],
          },
        ],
      };
    }
    if (name === discoverHttpModelsRpc.name) {
      return { models: ["gpt-4o-mini", "gpt-4.1-nano"] };
    }
    if (name === testNamingRpc.name) {
      return {
        title: "排查构建超时",
        keptExisting: false,
        rawOutput: "排查构建超时",
        durationMs: 312,
        engineUsed: "http",
        modelUsed: "gpt-4o-mini",
      };
    }
    return {};
  });

  ui.setSettingsState({
    status: "ready",
    revision: "rev-1",
    values: defaults,
    saving: false,
    saveError: null,
    save: async (values: { engine?: string; httpModel?: string }) => {
      if (!saveShouldSucceed) return false;
      savedRecords.push(values);
      ui.setSettingsState({
        status: "ready",
        revision: "rev-2",
        values,
        saving: false,
        saveError: null,
        save: async () => true,
        reset: async () => true,
        reload: async () => {},
      });
      return true;
    },
    reset: async () => true,
    reload: async () => {},
  });

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      React.createElement(ui.TabAutoNamingSettings, {
        theme,
        host: { id: "h1", label: "Local" },
        layout: { compact: false, platform: "web" },
      }),
    );
  });

  // Switch engine to HTTP -> HTTP fields & API key card appear
  const engineSelect = renderer.root.findByProps({ testID: "tab-auto-naming-engine" });
  await act(async () => {
    engineSelect.props.onValueChange("http");
  });

  // Attempting to save HTTP with empty URL/model triggers validation error without calling settings.save
  const saveButton = renderer.root.findByProps({ testID: "zeonest-kit-save" });
  await act(async () => {
    saveButton.props.onPress();
  });
  assert.equal(savedRecords.length, 0);
  const validationNode = renderer.root.findByProps({ testID: "zeonest-kit-settings-validation-error" });
  assert.match(String(validationNode.children.join("")), /Base URL|模型/);

  // Save API key independently via secretSaveRpc
  const apiKeyInput = renderer.root.findByProps({ testID: "tab-auto-naming-api-key-input" });
  await act(async () => {
    apiKeyInput.props.onChangeText("sk-test-secret-9999");
  });
  const saveKeyBtn = renderer.root.findByProps({ testID: "tab-auto-naming-save-key" });
  await act(async () => {
    saveKeyBtn.props.onPress();
  });
  assert.ok(rpcLog.some((call) => call.name === secretSaveRpc.name));
  assert.match(textContent(renderer), /sk-t••••9999/);

  // Fill Base URL + discover models + pick model
  const baseUrlInput = renderer.root.findByProps({ testID: "tab-auto-naming-http-url" });
  await act(async () => {
    baseUrlInput.props.onChangeText("https://api.example.com/v1");
  });
  const discoverBtn = renderer.root.findByProps({ testID: "tab-auto-naming-discover-models" });
  await act(async () => {
    discoverBtn.props.onPress();
  });
  assert.ok(rpcLog.some((call) => call.name === discoverHttpModelsRpc.name));

  const modelInput = renderer.root.findByProps({ testID: "tab-auto-naming-http-model" });
  await act(async () => {
    modelInput.props.onChangeText("gpt-4o-mini");
  });

  // Save returns false -> retains draft and displays error
  saveShouldSucceed = false;
  await act(async () => {
    renderer.root.findByProps({ testID: "zeonest-kit-save" }).props.onPress();
  });
  assert.equal(savedRecords.length, 0);
  assert.ok(renderer.root.findByProps({ testID: "zeonest-kit-settings-save-error" }));

  // Save succeeds
  saveShouldSucceed = true;
  await act(async () => {
    renderer.root.findByProps({ testID: "zeonest-kit-save" }).props.onPress();
  });
  assert.equal(savedRecords.length, 1);
  assert.equal(savedRecords[0]?.engine, "http");
  assert.equal(savedRecords[0]?.httpModel, "gpt-4o-mini");

  // Run test preview
  const testRunBtn = renderer.root.findByProps({ testID: "tab-auto-naming-run-test" });
  await act(async () => {
    testRunBtn.props.onPress();
  });
  assert.ok(rpcLog.some((call) => call.name === testNamingRpc.name));
  assert.match(textContent(renderer), /排查构建超时/);
  assert.match(textContent(renderer), /312 ms/);

  // Compact layout renders cleanly
  await act(async () => {
    renderer.update(
      React.createElement(ui.TabAutoNamingSettings, {
        theme,
        host: { id: "h1", label: "Local" },
        layout: { compact: true, platform: "ios" },
      }),
    );
  });
  assert.ok(renderer.root.findByProps({ testID: "tab-auto-naming-settings-root" }));

  await act(async () => {
    renderer.unmount();
  });
});
