import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import type {
  PluginAgentPanelProps,
  PluginChatFooterItemProps,
  PluginComposerPillItemProps,
  PluginComposerPillPopoverProps,
  PluginSubscriptionState,
  PluginSurfaceProps,
  SettingsState,
} from "@getpaseo/plugin/client";
import type { AgentStatsSnapshot } from "../../shared/contracts";
import { preferencesSchema } from "../../shared/settings";

const require = createRequire(import.meta.url);

const compiled = await build({
  stdin: {
    contents: `
      export { default as contributeClient } from './index';
      export { SessionStatsPill } from './pill';
      export { SessionStatsChatFooter } from './footer';
      export { SessionStatsPopover } from './popover';
      export { SessionStatsPanel } from './panel';
      export { clearAllPanelIntents } from './panel-intent';
      export { SessionStatsSettings } from './settings';
      export {
        setSettingsState,
        setSubscriptionControl,
        setRpcHandlers,
        setWorkspaceLayoutOpen,
        setAgentSnapshot,
        getSubscriptionCalls,
        getCopiedTexts,
        getScrollCalls,
        resetHostStubs,
      } from '@getpaseo/plugin/client';
    `,
    resolveDir: fileURLToPath(new URL("../../client", import.meta.url)),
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
      name: "native-host",
      setup(builder) {
        builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ }, () => ({
          path: "test-host-singleton",
          namespace: "test-host",
        }));
        builder.onLoad({ filter: /.*/, namespace: "test-host" }, () => ({
          loader: "js",
          contents: `
            import React, { useEffect, useRef } from 'react';
            const component = (name) => (props) => React.createElement(name, props, props.children);
            export const Text = component('Text');
            export const View = component('View');
            export const Pressable = component('Pressable');
            export const ScrollView = React.forwardRef((props, ref) => {
              React.useImperativeHandle(ref, () => ({
                scrollTo(params) { scrollCalls.push({ kind: 'scrollView', ...params }); },
                scrollToEnd(params) { scrollCalls.push({ kind: 'scrollViewEnd', ...(params ?? {}) }); },
              }));
              return React.createElement('ScrollView', props, props.children);
            });
            export const TextInput = component('TextInput');
            export const Icon = component('Icon');
            export const Markdown = component('Markdown');
            export const ComposerPill = component('ComposerPill');
            export const copyText = async (val) => { copiedTexts.push(String(val)); };
            export const FlatList = React.forwardRef((props, ref) => {
              React.useImperativeHandle(ref, () => ({
                scrollToIndex(params) { scrollCalls.push(params); },
                scrollToOffset(params) { scrollCalls.push(params); },
              }));
              const {
                data: rawData,
                renderItem,
                keyExtractor,
                ListHeaderComponent,
                ListFooterComponent,
                ListEmptyComponent,
                onScrollToIndexFailed: _onFail,
                ...restProps
              } = props;
              const data = Array.isArray(rawData) ? rawData : [];
              const resolveSlot = (slot) => (typeof slot === 'function' ? React.createElement(slot) : slot ?? null);
              return React.createElement(
                'FlatList',
                restProps,
                resolveSlot(ListHeaderComponent),
                data.length === 0
                  ? resolveSlot(ListEmptyComponent)
                  : data.map((item, index) =>
                      React.createElement(
                        React.Fragment,
                        { key: keyExtractor ? keyExtractor(item, index) : String(index) },
                        renderItem ? renderItem({ item, index }) : null,
                      ),
                    ),
                resolveSlot(ListFooterComponent),
              );
            });
            export const SettingsAction = component('SettingsAction');
            export const SettingsCard = component('SettingsCard');
            export const SettingsInput = component('SettingsInput');
            export const SettingsRow = component('SettingsRow');
            export const SettingsSection = component('SettingsSection');
            export const SettingsSelect = component('SettingsSelect');
            export const SettingsSwitch = component('SettingsSwitch');

            let settingsState;
            let subControl = {
              status: { status: 'live' },
              initialEvent: null,
              listeners: new Set(),
              calls: [],
            };
            let rpcHandlers = {};
            let workspaceLayoutOpen = () => ({ tabId: 'tab-1', paneId: 'pane-1' });
            let agentSnapshot = null;
            let copiedTexts = [];
            let scrollCalls = [];

            export const setSettingsState = (value) => { settingsState = value; };
            export const useSettings = () => settingsState;

            export const setSubscriptionControl = (next) => {
              subControl = {
                status: next.status ?? { status: 'live' },
                initialEvent: next.initialEvent ?? null,
                listeners: next.listeners ?? new Set(),
                calls: next.calls ?? [],
              };
            };
            export const getSubscriptionCalls = () => subControl.calls;

            export const useSubscription = (contract, input, onEvent) => {
              const callbackRef = useRef(onEvent);
              callbackRef.current = onEvent;
              const key = JSON.stringify({ name: contract?.name, input });
              useEffect(() => {
                subControl.calls.push({ name: contract?.name, input });
                const listener = (event) => callbackRef.current(event);
                subControl.listeners.add(listener);
                if (subControl.initialEvent) {
                  callbackRef.current(subControl.initialEvent);
                }
                return () => {
                  subControl.listeners.delete(listener);
                };
              }, [key]);
              return subControl.status;
            };

            export const setRpcHandlers = (handlers) => { rpcHandlers = handlers; };
            export const useRpc = (contract) => async (input) => {
              const fn = rpcHandlers[contract.name];
              if (!fn) throw new Error('Unhandled RPC: ' + contract.name);
              return fn(input);
            };

            export const setWorkspaceLayoutOpen = (fn) => { workspaceLayoutOpen = fn; };
            export const useWorkspaceLayout = (workspaceId) => ({
              workspaceId,
              open: (target, options) => workspaceLayoutOpen(target, options),
              focus() {},
              close() {},
              move() {},
              closePane() {},
              explorer: { show() {}, hide() {}, toggle() {} },
              get: () => ({ panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: false } }),
              subscribe: () => () => {},
            });

            export const setAgentSnapshot = (agent) => { agentSnapshot = agent; };
            export const useAgent = (_ref, selector) => {
              if (!agentSnapshot) return null;
              return selector ? selector(agentSnapshot) : agentSnapshot;
            };

            export const resetHostStubs = () => {
              subControl = { status: { status: 'live' }, initialEvent: null, listeners: new Set(), calls: [] };
              rpcHandlers = {};
              workspaceLayoutOpen = () => ({ tabId: 'tab-1', paneId: 'pane-1' });
              agentSnapshot = null;
              copiedTexts = [];
              scrollCalls = [];
            };
            export const getCopiedTexts = () => copiedTexts;
            export const getScrollCalls = () => scrollCalls;
          `,
        }));
      },
    },
  ],
});

interface CompiledExports {
  contributeClient: typeof import("../../client/index").default;
  SessionStatsPill: typeof import("../../client/pill").SessionStatsPill;
  SessionStatsChatFooter: typeof import("../../client/footer").SessionStatsChatFooter;
  SessionStatsPopover: typeof import("../../client/popover").SessionStatsPopover;
  SessionStatsPanel: typeof import("../../client/panel").SessionStatsPanel;
  clearAllPanelIntents: typeof import("../../client/panel-intent").clearAllPanelIntents;
  SessionStatsSettings: typeof import("../../client/settings").SessionStatsSettings;
  setSettingsState(state: SettingsState<typeof preferencesSchema>): void;
  setSubscriptionControl(next: {
    status?: PluginSubscriptionState;
    initialEvent?: AgentStatsSnapshot | null;
    listeners?: Set<(event: AgentStatsSnapshot) => void>;
    calls?: Array<{ name: string; input: unknown }>;
  }): void;
  setRpcHandlers(handlers: Record<string, (input: unknown) => Promise<unknown>>): void;
  setWorkspaceLayoutOpen(fn: (target: unknown, options: unknown) => unknown): void;
  setAgentSnapshot(agent: Partial<PluginAgentSnapshot> | null): void;
  getSubscriptionCalls(): Array<{ name: string; input: unknown }>;
  getCopiedTexts(): string[];
  getScrollCalls(): unknown[];
  resetHostStubs(): void;
}

const mod = { exports: {} as CompiledExports };
new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, mod, mod.exports);

const {
  contributeClient,
  SessionStatsPill,
  SessionStatsChatFooter,
  SessionStatsPopover,
  SessionStatsPanel,
  clearAllPanelIntents,
  SessionStatsSettings,
  setSettingsState,
  setSubscriptionControl,
  setRpcHandlers,
  setWorkspaceLayoutOpen,
  setAgentSnapshot,
  getSubscriptionCalls,
  getCopiedTexts,
  getScrollCalls,
  resetHostStubs: rawResetHostStubs,
} = mod.exports;

export function resetHostStubs(): void {
  clearAllPanelIntents();
  rawResetHostStubs();
}

export {
  contributeClient,
  SessionStatsPill,
  SessionStatsChatFooter,
  SessionStatsPopover,
  SessionStatsPanel,
  SessionStatsSettings,
  setSettingsState,
  setSubscriptionControl,
  setRpcHandlers,
  setWorkspaceLayoutOpen,
  setAgentSnapshot,
  getSubscriptionCalls,
  getCopiedTexts,
  getScrollCalls,
};

export const baseTheme = {
  colors: {
    surface0: "#101010",
    surface1: "#202020",
    surface2: "#303030",
    border: "#404040",
    foreground: "#eeeeee",
    foregroundMuted: "#aaaaaa",
    accent: "#7777ff",
    accentForeground: "#ffffff",
    statusSuccess: "#11aa11",
    statusWarning: "#ffbb00",
    statusDanger: "#ff1111",
  },
};

export const surfaceProps: PluginSurfaceProps = {
  host: { id: "host-1", label: "Local" },
  layout: { compact: false, platform: "web" },
  theme: baseTheme,
};

export const pillProps: PluginComposerPillItemProps = {
  ...surfaceProps,
  workspaceId: "w1",
  agentId: "a1",
  openScreen() {},
  openPopover() {},
};

export const footerProps: PluginChatFooterItemProps = {
  ...surfaceProps,
  agentId: "a1",
  openScreen() {},
};

export const popoverProps: PluginComposerPillPopoverProps = {
  ...surfaceProps,
  workspaceId: "w1",
  agentId: "a1",
  close() {},
  openScreen() {},
};

export const panelProps: PluginAgentPanelProps = {
  ...surfaceProps,
  context: "agent",
  agentId: "a1",
  workspaceId: "w1",
  params: { agentId: "a1" },
  revision: 1,
  tab: {
    id: "tab-1",
    setModified() {},
    setTitle() {},
    state: undefined,
    setState() {},
  },
  openScreen() {},
};

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
