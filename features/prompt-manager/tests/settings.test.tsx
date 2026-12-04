import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type { PluginSurfaceProps, SettingsState } from "@getpaseo/plugin/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { build } from "esbuild";
import { act, createElement } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import contributeSettings from "../server/settings";
import type settingsDescriptorType from "../client/settings";
import {
  defaultPromptManagerPreferences,
  promptManagerPreferences,
  promptManagerPreferencesSchema,
  type PromptManagerPreferences,
} from "../shared/settings";

type MockSettingsState = SettingsState<typeof promptManagerPreferencesSchema>;

interface MockSettingsHost {
  state: MockSettingsState;
  saved: Array<{ values: PromptManagerPreferences; revision: string }>;
  resets: number;
  reloads: number;
}

const mockSettingsHost: MockSettingsHost = {
  state: {
    status: "ready",
    values: { ...defaultPromptManagerPreferences },
    revision: "rev-1",
    saving: false,
    saveError: null,
    save: async (values, revision) => {
      mockSettingsHost.saved.push({ values, revision });
      return true;
    },
    reset: async () => {
      mockSettingsHost.resets++;
      return true;
    },
    reload: async () => {
      mockSettingsHost.reloads++;
    },
  },
  saved: [],
  resets: 0,
  reloads: 0,
};

const nativeSettingsHostPlugin = {
  name: "prompt-manager-settings-test-host",
  setup(builder: import("esbuild").PluginBuild) {
    builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(\/ui)?|react-native)$/ }, (args) => ({
      path: args.path,
      namespace: "test-host",
    }));
    builder.onLoad({ filter: /.*/, namespace: "test-host" }, () => ({
      loader: "js",
      contents: `
        import React from 'react';
        const make = name => props => React.createElement(name, props, props.children);
        export const Text = make('Text'), View = make('View'), Pressable = make('Pressable'), Icon = make('Icon');
        export const SettingsSection = make('SettingsSection'), SettingsCard = make('SettingsCard');
        export const SettingsRow = make('SettingsRow'), SettingsSwitch = make('SettingsSwitch');
        export const SettingsSelect = make('SettingsSelect'), SettingsAction = make('SettingsAction');
        export const useSettings = () => globalThis.__promptSettingsMock.state;
      `,
    }));
  },
};

const require = createRequire(import.meta.url);

async function loadSettingsModule() {
  const compiled = await build({
    entryPoints: [new URL("../client/settings.tsx", import.meta.url).pathname],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    external: ["react", "react/jsx-runtime", "@getpaseo/plugin", "zod"],
    plugins: [nativeSettingsHostPlugin],
  });
  const mod = { exports: {} as { default: typeof settingsDescriptorType } };
  new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, mod, mod.exports);
  return mod.exports.default;
}

const settingsDescriptor = await loadSettingsModule();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, __promptSettingsMock: mockSettingsHost });

const theme: PluginSurfaceProps["theme"] = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f5f5f5",
    surface2: "#e8e8e8",
    border: "#d4d4d4",
    foreground: "#111111",
    foregroundMuted: "#666666",
    accent: "#0055cc",
    accentForeground: "#ffffff",
    statusSuccess: "#15803d",
    statusWarning: "#b45309",
    statusDanger: "#b91c1c",
  },
};

function findByTestId(root: ReactTestRenderer, testID: string): ReactTestInstance {
  const matches = root.root.findAll((node) => typeof node.type === "string" && node.props?.testID === testID);
  assert.ok(matches.length >= 1, `Expected to find element with testID="${testID}"`);
  return matches[0]!;
}

test("settings schema parses empty object to full defaults and server settings registers definition", () => {
  const parsed = promptManagerPreferencesSchema.parse({});
  assert.deepEqual(parsed, {
    wideEditorLayout: "split",
    editorFontSize: "standard",
    highlightPlaceholdersInEditor: true,
    insertAtCursor: true,
    cursorSyncPlaceholder: true,
    compactPlaceholderInteraction: "modal",
    compactAnnotateMode: true,
    showCollapsedSummary: true,
    showLocateButton: true,
  });

  const registered: unknown[] = [];
  const cleanup = contributeSettings({
    registerSettings(definition: unknown) {
      registered.push(definition);
    },
  } as unknown as PluginServerContext);
  assert.deepEqual(registered, [promptManagerPreferences]);
  cleanup();
});

test("PromptManagerSettings saves modified interactive toggles and handles invalid reset", async () => {
  mockSettingsHost.saved = [];
  mockSettingsHost.resets = 0;
  mockSettingsHost.reloads = 0;
  mockSettingsHost.state = {
    status: "ready",
    values: { ...defaultPromptManagerPreferences },
    revision: "rev-1",
    saving: false,
    saveError: null,
    save: async (values, revision) => {
      mockSettingsHost.saved.push({ values, revision });
      return true;
    },
    reset: async () => {
      mockSettingsHost.resets++;
      return true;
    },
    reload: async () => {
      mockSettingsHost.reloads++;
    },
  };

  const surfaceProps: PluginSurfaceProps = {
    theme,
    host: { id: "local", label: "Local" },
    layout: { compact: false, platform: "web" },
  };

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(settingsDescriptor.Component, surfaceProps));
  });

  assert.equal(findByTestId(renderer, "zeonest-kit-save").props.disabled, true);
  assert.equal(findByTestId(renderer, "zeonest-kit-defaults").props.disabled, true);

  await act(async () => {
    findByTestId(renderer, "pm-setting-wide-layout").props.onValueChange("stacked");
    findByTestId(renderer, "pm-setting-highlight").props.onValueChange(false);
    findByTestId(renderer, "pm-setting-cursor-sync").props.onValueChange(false);
  });

  assert.equal(findByTestId(renderer, "zeonest-kit-save").props.disabled, false);
  assert.equal(findByTestId(renderer, "zeonest-kit-defaults").props.disabled, false);

  await act(async () => {
    findByTestId(renderer, "zeonest-kit-save").props.onPress();
  });

  assert.equal(mockSettingsHost.saved.length, 1);
  assert.equal(mockSettingsHost.saved[0]!.revision, "rev-1");
  assert.equal(mockSettingsHost.saved[0]!.values.wideEditorLayout, "stacked");
  assert.equal(mockSettingsHost.saved[0]!.values.highlightPlaceholdersInEditor, false);
  assert.equal(mockSettingsHost.saved[0]!.values.cursorSyncPlaceholder, false);
  assert.match(findByTestId(renderer, "zeonest-kit-settings-notice").props.children, /配置已保存/);

  await act(async () => {
    findByTestId(renderer, "zeonest-kit-reload").props.onPress();
  });
  assert.equal(mockSettingsHost.reloads, 1);

  await act(async () => { renderer.unmount(); });

  // Invalid settings state offers explicit reset
  mockSettingsHost.state = {
    status: "invalid",
    error: "invalid format",
    revision: "rev-bad",
    saving: false,
    saveError: null,
    save: async () => false,
    reset: async () => {
      mockSettingsHost.resets++;
      return true;
    },
    reload: async () => {
      mockSettingsHost.reloads++;
    },
  };

  let invalidRenderer!: ReactTestRenderer;
  await act(async () => {
    invalidRenderer = create(createElement(settingsDescriptor.Component, surfaceProps));
  });

  await act(async () => {
    findByTestId(invalidRenderer, "zeonest-kit-settings-invalid-reset").props.onPress();
  });
  assert.equal(mockSettingsHost.resets, 1);

  await act(async () => { invalidRenderer.unmount(); });
});
