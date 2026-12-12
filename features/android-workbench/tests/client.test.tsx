import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import type { PluginClientContext, PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import {
  DEFAULT_WORKBENCH_STATE,
  explorerListRpc,
  explorerPreviewRpc,
  getStateRpc,
  launchExternalScrcpyRpc,
  listDevicesRpc,
  listProcessesRpc,
  logcatSubscription,
  mirrorInputRpc,
  mirrorSubscription,
  probeToolsRpc,
  updateStateRpc,
  type DeviceListResult,
} from "../shared/contracts";
import { encodeMirrorMeta } from "../shared/mirror-protocol";
import { DEFAULT_PREFERENCES } from "../shared/settings";

const require = createRequire(import.meta.url);
const compiled = await build({
  stdin: {
    contents: `
      export { default as contribute, ANDROID_WORKBENCH_SCREEN_ID, ANDROID_WORKBENCH_SIDEBAR_ID } from './index';
      export { AndroidWorkbenchScreen } from './screen';
      export { AndroidWorkbenchSettings, ANDROID_WORKBENCH_SETTINGS_ID } from './settings';
    `,
    resolveDir: new URL("../client", import.meta.url).pathname,
    loader: "tsx",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  external: ["react", "react/jsx-runtime"],
  plugins: [
    {
      name: "test-paseo-host",
      setup(builder) {
        builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ }, (args) => ({
          path: args.path,
          namespace: "test-host",
        }));
        builder.onLoad({ filter: /.*/, namespace: "test-host" }, (args) => {
          if (args.path.endsWith("/client")) {
            return {
              loader: "js",
              contents: `
                import { useCallback, useEffect, useRef, useState } from "react";
                export const useRpc = contract => useCallback(input => globalThis.__androidHost.rpc[contract.name](input), [contract.name]);
                export const useSettings = () => globalThis.__androidHost.settings;
                export function useSubscription(contract, input, onEvent) {
                  const ref = useRef(onEvent);
                  ref.current = onEvent;
                  const key = JSON.stringify(input ?? {});
                  const [state, setState] = useState({ status: "connecting" });
                  useEffect(() => {
                    let active = true;
                    const sub = globalThis.__androidHost.subscribe;
                    const stop = sub(contract.name, input, {
                      event(payload) { if (active) ref.current(payload); },
                      closed(err) { if (active) setState(err ? { status: "error", error: err } : { status: "closed" }); },
                    });
                    setState({ status: "live" });
                    return () => { active = false; stop?.(); };
                  }, [contract, key]);
                  return state;
                }
              `,
            };
          }
          if (args.path === "react-native") {
            return {
              loader: "js",
              contents: `
                import React from 'react';
                const comp = name => React.forwardRef((props, ref) => React.createElement(name, { ...props, ref }, props.children));
                export const View = comp('View');
                export const Text = comp('Text');
                export const Image = comp('Image');
                export const Pressable = comp('Pressable');
                export const StyleSheet = { create: s => s, hairlineWidth: 1 };
                export const Platform = { select: m => m.default ?? m.ios };
              `,
            };
          }
          return {
            loader: "js",
            contents: `
              import React, { useImperativeHandle } from 'react';
              const comp = name => React.forwardRef((props, ref) => React.createElement(name, { ...props, ref }, props.children));
              export const Icon = comp('Icon');
              export const Loading = comp('Loading');
              export const SidebarRow = comp('SidebarRow');
              export const ScrollView = React.forwardRef((props, ref) => {
                useImperativeHandle(ref, () => ({ scrollToEnd() {} }), []);
                return React.createElement('ScrollView', props, props.children);
              });
              export const TextInput = comp('TextInput');
              export const Modal = Object.assign(
                ({ open, title, children }) => open ? React.createElement('Modal', { title }, children) : null,
                { Content: comp('ModalContent') }
              );
              export const HtmlFrame = React.forwardRef((props, ref) => {
                useImperativeHandle(ref, () => ({
                  postMessage(msg) { globalThis.__androidHost.frameMessages.push(msg); },
                }), []);
                globalThis.__androidHost.lastFrameProps = props;
                return React.createElement('HtmlFrame', props);
              });
              export const SettingsSection = comp('SettingsSection');
              export const SettingsCard = comp('SettingsCard');
              export const SettingsRow = comp('SettingsRow');
              export const SettingsInput = comp('SettingsInput');
              export const SettingsSelect = comp('SettingsSelect');
              export const SettingsSwitch = comp('SettingsSwitch');
              export const SettingsAction = comp('SettingsAction');
              export const copyText = async text => { globalThis.__androidHost.copied.push(text); };
              export const useToast = () => ({
                show(msg) { globalThis.__androidHost.toasts.push(msg); },
                error(msg) { globalThis.__androidHost.toasts.push('ERR:' + msg); },
              });
            `,
          };
        });
      },
    },
  ],
});

interface MockHostState {
  rpc: Record<string, (input: unknown) => Promise<unknown>>;
  subscribe: (
    name: string,
    input: unknown,
    observer: { event(payload: unknown): void; closed(err?: Error): void },
  ) => () => void;
  settings: unknown;
  frameMessages: unknown[];
  lastFrameProps: { onMessage?: (msg: unknown) => void } | null;
  copied: string[];
  toasts: string[];
}

const g = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT: boolean;
  __androidHost: MockHostState;
};
g.IS_REACT_ACT_ENVIRONMENT = true;

const mod = { exports: {} as Record<string, unknown> };
new Function("exports", "require", "module", compiled.outputFiles[0]!.text)(mod.exports, require, mod);
const clientMod = mod.exports as {
  contribute: (client: PluginClientContext) => () => void;
  ANDROID_WORKBENCH_SCREEN_ID: string;
  ANDROID_WORKBENCH_SIDEBAR_ID: string;
  ANDROID_WORKBENCH_SETTINGS_ID: string;
  AndroidWorkbenchScreen: React.ComponentType<PluginScreenProps & { onOpenSettings?: () => void }>;
  AndroidWorkbenchSettings: React.ComponentType<PluginScreenProps>;
};

const baseProps: PluginScreenProps = {
  theme: {
    colors: {
      surface0: "#111318",
      surface1: "#1a1d24",
      surface2: "#242934",
      border: "#2e3440",
      foreground: "#f4f6fa",
      foregroundMuted: "#9aa4b2",
      accent: "#3b82f6",
      accentForeground: "#ffffff",
      statusSuccess: "#22c55e",
      statusWarning: "#f59e0b",
      statusDanger: "#ef4444",
    },
  },
  host: { id: "host-1", label: "Local" },
  layout: { compact: false, platform: "web" },
  params: {},
  openScreen() {},
};

function allText(root: ReactTestInstance): string {
  return root
    .findAllByType("Text" as never)
    .map((n) => n.children.map((c) => (typeof c === "string" ? c : "")).join(""))
    .join(" ");
}

test("client/index.ts registers 工作台：Android sidebar item, full screen, and global command", () => {
  const screens: Array<{ id: string; title: string }> = [];
  const sidebars: Array<{ id: string; title: string; Component: React.ComponentType<PluginSidebarItemProps> }> = [];
  const commands: Array<{ id: string; title: string; context: string }> = [];
  let openedSettings = "";
  let cleaned = 0;

  const mockClient = {
    addScreen(s: { id: string; title: string; Component: React.ComponentType<PluginScreenProps> }) {
      screens.push({ id: s.id, title: s.title });
      return () => { cleaned += 1; };
    },
    addSidebarHeaderItem(item: { id: string; title: string; Component: React.ComponentType<PluginSidebarItemProps> }) {
      sidebars.push(item);
      return () => { cleaned += 1; };
    },
    addCommandCenterItem(cmd: { id: string; title: string; context: string }) {
      commands.push({ id: cmd.id, title: cmd.title, context: cmd.context });
      return () => { cleaned += 1; };
    },
    openSettings(id: string) {
      openedSettings = id;
    },
  } as unknown as PluginClientContext;

  const stop = clientMod.contribute(mockClient);
  assert.equal(screens[0]?.id, clientMod.ANDROID_WORKBENCH_SCREEN_ID);
  assert.equal(screens[0]?.title, "工作台：Android");
  assert.equal(sidebars[0]?.id, clientMod.ANDROID_WORKBENCH_SIDEBAR_ID);
  assert.equal(sidebars[0]?.title, "工作台：Android");
  assert.equal(commands[0]?.title, "工作台：Android");
  assert.equal(commands[0]?.context, "global");

  // Render sidebar row and confirm exact "工作台：Android" label
  let openedScreenId = "";
  let tree: ReactTestRenderer | null = null;
  act(() => {
    tree = create(
      React.createElement(sidebars[0]!.Component, {
        ...baseProps,
        currentScreen: null,
        openScreen(inp: { screenId: string }) {
          openedScreenId = inp.screenId;
        },
        openPopover() {},
      }),
    );
  });
  const row = tree!.root.findByType("SidebarRow" as never);
  assert.equal(row.props.label, "工作台：Android");
  act(() => row.props.onPress());
  assert.equal(openedScreenId, clientMod.ANDROID_WORKBENCH_SCREEN_ID);
  act(() => tree!.unmount());

  stop();
  assert.equal(cleaned, 3);
  assert.equal(openedSettings, "");
});

test("AndroidWorkbenchScreen renders Logcat stream, Explorer preview, Mirror scrcpy/actions, and Settings probe", async () => {
  const subObservers = new Map<string, (ev: unknown) => void>();
  const sentInputs: unknown[] = [];
  let launchedScrcpySerial = "";

  const mockDevices: DeviceListResult = {
    tools: {
      sdkRoot: "/sdk",
      adb: { path: "/sdk/platform-tools/adb", version: "37.0.3", source: "sdk" },
      scrcpy: { path: "/opt/homebrew/bin/scrcpy", version: "3.1", majorVersion: 3, serverPath: "/opt/homebrew/share/scrcpy/scrcpy-server", source: "system" },
      issues: [],
    },
    devices: [
      {
        serial: "emulator-5554",
        state: "device",
        model: "Pixel 8",
        isEmulator: true,
        isWireless: false,
        avdName: "medium_phone",
        androidVersion: "15",
        apiLevel: "35",
        resolution: "1080x2400",
        batteryLevel: 92,
      },
    ],
    avds: ["medium_phone"],
    issues: [],
  };

  g.__androidHost = {
    rpc: {
      [listDevicesRpc.name]: async () => mockDevices,
      [getStateRpc.name]: async () => ({ ...DEFAULT_WORKBENCH_STATE }),
      [updateStateRpc.name]: async (patch) => ({ ...DEFAULT_WORKBENCH_STATE, ...(patch as object) }),
      [listProcessesRpc.name]: async () => ({ processes: [{ pid: 400, name: "com.acme.app" }] }),
      [explorerListRpc.name]: async () => ({
        path: "/sdcard",
        resolvedPath: "/sdcard",
        entries: [
          {
            name: "config.json",
            path: "/sdcard/config.json",
            kind: "file",
            size: 32,
            permissions: "-rw-r--r--",
            modifiedAt: "2025-12-12 10:00",
            isHidden: false,
          },
        ],
      }),
      [explorerPreviewRpc.name]: async () => ({
        path: "/sdcard/config.json",
        name: "config.json",
        size: 32,
        mimeType: "application/json",
        previewKind: "text",
        text: "{\"env\":\"staging\"}",
        lineCount: 1,
      }),
      [mirrorInputRpc.name]: async (input) => {
        sentInputs.push(input);
        return { ok: true, mode: "scrcpy" };
      },
      [launchExternalScrcpyRpc.name]: async (input) => {
        launchedScrcpySerial = (input as { serial: string }).serial;
        return { launched: true, pid: 9999, command: "scrcpy -s emulator-5554" };
      },
      [probeToolsRpc.name]: async () => mockDevices.tools,
    },
    subscribe(name, _input, observer) {
      subObservers.set(name, observer.event);
      return () => {
        subObservers.delete(name);
      };
    },
    settings: {
      status: "ready",
      values: { ...DEFAULT_PREFERENCES },
      revision: "1",
      saving: false,
      save: async () => true,
      reload: async () => {},
    },
    frameMessages: [],
    lastFrameProps: null,
    copied: [],
    toasts: [],
  };

  let renderer: ReactTestRenderer | null = null;
  await act(async () => {
    renderer = create(React.createElement(clientMod.AndroidWorkbenchScreen, baseProps));
    await new Promise((r) => setTimeout(r, 20));
  });

  // Push live Logcat batch
  await act(async () => {
    subObservers.get(logcatSubscription.name)?.({ kind: "status", state: "connected" });
    subObservers.get(logcatSubscription.name)?.({
      kind: "batch",
      entries: [
        {
          id: 1,
          timestamp: "12-12 10:00:01.000",
          pid: 400,
          tid: 401,
          level: "E",
          tag: "HttpClient",
          message: "Timeout connecting to API",
          raw: "12-12 10:00:01.000 400 401 E HttpClient: Timeout connecting to API",
        },
      ],
    });
  });

  const logcatText = allText(renderer!.root);
  assert.ok(logcatText.includes("工作台：Android"));
  assert.ok(logcatText.includes("Timeout connecting to API"));
  assert.ok(logcatText.includes("com.acme.app"));

  // Switch to Device Explorer tab and preview config.json
  const explorerTab = renderer!.root
    .findAllByType("Pressable" as never)
    .find((p) => p.props.accessibilityRole === "tab" && allText(p).includes("文件浏览器"));
  assert.ok(explorerTab);
  await act(async () => {
    explorerTab.props.onPress();
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(allText(renderer!.root).includes("config.json"));

  const fileRow = renderer!.root
    .findAllByType("Pressable" as never)
    .find((p) => allText(p).includes("config.json"));
  assert.ok(fileRow);
  await act(async () => {
    fileRow.props.onPress();
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(allText(renderer!.root).includes("\"env\": \"staging\""));

  // Switch to Mirror tab, push meta frame, trigger external scrcpy & Back button
  const mirrorTab = renderer!.root
    .findAllByType("Pressable" as never)
    .find((p) => p.props.accessibilityRole === "tab" && allText(p).includes("设备投屏"));
  assert.ok(mirrorTab);
  await act(async () => {
    mirrorTab.props.onPress();
    await new Promise((r) => setTimeout(r, 20));
  });
  await act(async () => {
    g.__androidHost.lastFrameProps?.onMessage?.({ type: "ready" });
    subObservers.get(mirrorSubscription.name)?.(
      encodeMirrorMeta({ kind: "meta", engine: "scrcpy", codec: "h264", width: 1080, height: 2400 }),
    );
  });
  assert.ok(allText(renderer!.root).includes("scrcpy H.264"));

  const scrcpyBtn = renderer!.root
    .findAllByType("Pressable" as never)
    .find((p) => p.props.accessibilityRole === "button" && allText(p).includes("打开外部 scrcpy"));
  assert.ok(scrcpyBtn);
  await act(async () => {
    scrcpyBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 10));
  });
  assert.equal(launchedScrcpySerial, "emulator-5554");

  const backBtn = renderer!.root
    .findAllByType("Pressable" as never)
    .find((p) => p.props.accessibilityLabel === "返回 (Back)");
  assert.ok(backBtn);
  await act(async () => {
    backBtn.props.onPress();
    await new Promise((r) => setTimeout(r, 10));
  });
  assert.equal(sentInputs.length, 1);

  act(() => renderer!.unmount());

  // Render Settings screen and verify probe card renders detected tools
  let settingsTree: ReactTestRenderer | null = null;
  await act(async () => {
    settingsTree = create(React.createElement(clientMod.AndroidWorkbenchSettings, baseProps));
    await new Promise((r) => setTimeout(r, 20));
  });
  const settingsText = allText(settingsTree!.root);
  assert.ok(settingsText.includes("已就绪"));
  assert.ok(settingsText.includes("已匹配"));
  act(() => settingsTree!.unmount());
});
