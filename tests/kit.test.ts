import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { projectRoot } from "../tools/features.mjs";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function kitFixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(path.join(tmpdir(), "zeonest-kit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(path.join(projectRoot, "kit"), path.join(root, "kit"), { recursive: true });
  await symlink(path.join(projectRoot, "node_modules"), path.join(root, "node_modules"), "dir");
  const outfile = path.join(root, "kit-test.mjs");
  await build({
    absWorkingDir: root,
    stdin: {
      contents: `
export * from "./kit/client/index.ts";
export { setSettingsState } from "@getpaseo/plugin/client";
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
      name: "kit-test-host",
      setup(builder) {
        builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ }, ({ path: p }) => ({
          path: p,
          namespace: "kit-host",
        }));
        builder.onLoad({ filter: /.*/, namespace: "kit-host" }, ({ path: p }) => ({
          resolveDir: root,
          contents: p === "@getpaseo/plugin/client"
            ? 'import { useSyncExternalStore } from "react"; let state; const listeners = new Set(); export function setSettingsState(next) { state = next; for (const l of listeners) l(); } export function useSettings() { return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state, () => state); }'
            : p === "react-native"
              ? 'export const View = "View", Text = "Text", Pressable = "Pressable";'
              : ["Icon", "SettingsAction", "SettingsCard", "SettingsRow"]
                .map((name) => `export const ${name} = ${JSON.stringify(name)};`).join("\n"),
          loader: "js",
        }));
      },
    }],
  });
  return import(pathToFileURL(outfile).href);
}

const colors = Object.fromEntries([
  "surface0", "surface1", "surface2", "border", "foreground", "foregroundMuted",
  "accent", "accentForeground", "statusSuccess", "statusWarning", "statusDanger",
].map((key) => [key, "theme-" + key]));
const theme = { colors };
const layout = { compact: false, platform: "web" as const };

test("useDraftSettings and SettingsActionBar manage draft, validation, save errors, stale revisions, defaults, discard and reload", async (t) => {
  const { z } = await import("zod");
  const kit = await kitFixture(t);

  assert.equal(kit.deepEqual({ a: 1, b: [2, 3] }, { b: [2, 3], a: 1 }), true);
  assert.equal(kit.deepEqual({ a: 1, b: [2, 3] }, { a: 1, b: [3, 2] }), false);

  const schema = z.object({
    enabled: z.boolean().default(true),
    limit: z.number().int().min(1).max(100).default(10),
  });
  const definition = { id: "demo-prefs", scope: "host" as const, version: 1, schema };

  const saves: unknown[] = [];
  let saveResult = true;
  let reloadCalls = 0;
  let resetCalls = 0;

  const makeReady = (values = { enabled: true, limit: 10 }, revision = "rev-1", extra = {}) => ({
    status: "ready",
    revision,
    values,
    saving: false,
    saveError: null,
    save: async (next: unknown, rev: string) => {
      saves.push([next, rev]);
      if (saveResult) {
        kit.setSettingsState(makeReady(next as { enabled: boolean; limit: number }, `rev-${saves.length + 1}`));
      }
      return saveResult;
    },
    reload: async () => {
      reloadCalls++;
      kit.setSettingsState(makeReady({ enabled: false, limit: 25 }, "rev-reloaded"));
    },
    reset: async () => {
      resetCalls++;
      kit.setSettingsState(makeReady({ enabled: true, limit: 10 }, "rev-reset"));
      return true;
    },
    ...extra,
  });

  let latestController: any;
  function DemoScreen() {
    const controller = kit.useDraftSettings(definition, {
      parseDraft: (draft: { enabled: boolean; limit: number }) => (
        draft.limit >= 1 && draft.limit <= 100
          ? { ok: true, data: draft }
          : { ok: false, error: "上限需在 1 到 100 之间" }
      ),
      savedMessage: "已保存并立即生效。",
    });
    latestController = controller;
    return React.createElement(
      "View",
      null,
      React.createElement(kit.SettingsStateGate, {
        controller,
        children: (draft: { enabled: boolean; limit: number }) =>
          React.createElement("Text", { testID: "draft-value" }, `${draft.enabled}:${draft.limit}:${controller.epoch}`),
      }),
      React.createElement(kit.SettingsActionBar, {
        controller,
        theme,
        layout,
        hint: "保存后立即生效。",
      }),
    );
  }

  // 1. Loading state
  kit.setSettingsState({ status: "loading", saving: false, saveError: null, save: async () => false, reset: async () => false, reload: async () => {} });
  let root!: ReactTestRenderer;
  await act(async () => { root = create(React.createElement(DemoScreen)); });

  try {
    assert.equal(root.root.findAllByProps({ testID: "zeonest-kit-settings-loading" }).length, 1);
    assert.equal(root.root.findAllByProps({ testID: "zeonest-kit-settings-actions" }).length, 0);

    // 2. Invalid state offers explicit reload and reset, surfacing failed reset errors
    let resetResult = false;
    await act(async () => {
      kit.setSettingsState({
        status: "invalid",
        revision: "rev-bad",
        error: "corrupt json",
        saving: false,
        saveError: null,
        save: async () => false,
        reload: async () => { reloadCalls++; },
        reset: async () => {
          resetCalls++;
          if (resetResult) kit.setSettingsState(makeReady());
          return resetResult;
        },
      });
    });
    assert.equal(root.root.findAllByProps({ testID: "zeonest-kit-settings-error" }).length, 1);
    await act(async () => {
      root.root.findByProps({ testID: "zeonest-kit-settings-invalid-reset" }).props.onPress();
    });
    assert.equal(resetCalls, 1);
    assert.match(root.root.findByProps({ label: "无法读取配置" }).props.error, /重置配置未成功/);
    resetResult = true;
    await act(async () => {
      root.root.findByProps({ testID: "zeonest-kit-settings-invalid-reset" }).props.onPress();
    });
    assert.equal(resetCalls, 2);
    assert.equal(latestController.status, "ready");
    assert.equal(latestController.dirty, false);
    assert.equal(latestController.isDefault, true);
    assert.equal(root.root.findByProps({ testID: "zeonest-kit-save" }).props.disabled, true);
    assert.equal(root.root.findByProps({ testID: "zeonest-kit-defaults" }).props.disabled, true);
    assert.equal(root.root.findAllByProps({ testID: "zeonest-kit-discard" }).length, 0);

    // 3. Edit triggers dirty + validation error blocks save
    await act(async () => { latestController.patchDraft({ limit: 999 }); });
    assert.equal(latestController.dirty, true);
    assert.equal(root.root.findByProps({ testID: "zeonest-kit-save" }).props.disabled, false);
    assert.equal(root.root.findAllByProps({ testID: "zeonest-kit-discard" }).length, 1);

    await act(async () => { root.root.findByProps({ testID: "zeonest-kit-save" }).props.onPress(); });
    assert.equal(saves.length, 0);
    assert.match(root.root.findByProps({ testID: "zeonest-kit-settings-validation-error" }).props.children, /1 到 100/);

    // 4. Failed save returning false preserves draft and surfaces error (never falsely claims success)
    saveResult = false;
    await act(async () => { latestController.patchDraft({ limit: 42 }); });
    await act(async () => { root.root.findByProps({ testID: "zeonest-kit-save" }).props.onPress(); });
    assert.equal(saves.length, 1);
    assert.equal(latestController.dirty, true);
    assert.equal(latestController.draft.limit, 42);
    assert.equal(root.root.findAllByProps({ testID: "zeonest-kit-settings-save-error" }).length, 1);
    assert.equal(root.root.findAllByProps({ testID: "zeonest-kit-settings-notice" }).length, 0);

    // 5. Successful save clears dirty and shows notice
    saveResult = true;
    await act(async () => { root.root.findByProps({ testID: "zeonest-kit-save" }).props.onPress(); });
    assert.equal(saves.length, 2);
    assert.equal(latestController.dirty, false);
    assert.equal(latestController.draft.limit, 42);
    assert.equal(latestController.isDefault, false);
    assert.match(root.root.findByProps({ testID: "zeonest-kit-settings-notice" }).props.children, /已保存并立即生效/);

    // 6. applyDefaults fills defaults into local draft without writing yet
    const epochBeforeDefaults = latestController.epoch;
    await act(async () => { root.root.findByProps({ testID: "zeonest-kit-defaults" }).props.onPress(); });
    assert.equal(saves.length, 2);
    assert.equal(latestController.dirty, true);
    assert.deepEqual(latestController.draft, { enabled: true, limit: 10 });
    assert.equal(latestController.epoch, epochBeforeDefaults + 1);

    // 7. Remote revision update while dirty sets stale and protects draft until discard/reload
    await act(async () => {
      kit.setSettingsState(makeReady({ enabled: false, limit: 50 }, "rev-remote"));
    });
    assert.equal(latestController.stale, true);
    assert.deepEqual(latestController.draft, { enabled: true, limit: 10 });
    assert.equal(root.root.findByProps({ testID: "zeonest-kit-save" }).props.disabled, true);

    await act(async () => { root.root.findByProps({ testID: "zeonest-kit-discard" }).props.onPress(); });
    assert.equal(latestController.stale, false);
    assert.equal(latestController.dirty, false);
    assert.deepEqual(latestController.draft, { enabled: false, limit: 50 });

    // 8. Remote revision update while clean auto-syncs and bumps epoch
    const epochBeforeCleanSync = latestController.epoch;
    await act(async () => {
      kit.setSettingsState(makeReady({ enabled: true, limit: 77 }, "rev-remote-2"));
    });
    assert.deepEqual(latestController.draft, { enabled: true, limit: 77 });
    assert.equal(latestController.epoch, epochBeforeCleanSync + 1);

    // 9. Explicit reload refreshes from host
    await act(async () => { root.root.findByProps({ testID: "zeonest-kit-reload" }).props.onPress(); });
    assert.equal(reloadCalls, 1);
    assert.deepEqual(latestController.draft, { enabled: false, limit: 25 });
  } finally {
    await act(async () => root.unmount());
  }
});
