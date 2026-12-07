import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import type {
  PluginAgentPanelProps,
  PluginClientContext,
  PluginComposer,
  PluginWorkspaceLayoutState,
  PluginWorkspacePanelProps,
  SettingsState,
} from "@getpaseo/plugin/client";
import type { preferencesSchema } from "../../shared/settings";

const require = createRequire(import.meta.url);
const compiled = await build({
  stdin: {
    contents: `
      export { registerFileActivity } from './runtime';
      export { ActivityView, FileActivityPanel } from './panel';
      export { WorkspaceFileActivityPanel, formatAgentLabel, selectFocusedAgentId } from './workspace';
      export { FileActivitySettings } from './settings';
      export {
        setSettingsState,
        setPaseo,
        setClientAgents,
        setWorkspaceSnapshot,
        setLayoutState,
        setLayoutOpenHandler,
        setComposers,
      } from '@getpaseo/plugin/client';
      export { setCopyText, setToastHandler } from '@getpaseo/plugin/client/ui';
      export { Code } from './code';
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
        builder.onResolve(
          { filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ },
          (args) => ({ path: args.path, namespace: "test-host" }),
        );
        builder.onLoad({ filter: /.*/, namespace: "test-host" }, () => ({
          loader: "js",
          contents: `
            import React from 'react';
            const component = name => props => React.createElement(name, props, props.children);
            export const Platform = { OS: 'web' };
            export const StyleSheet = {
              hairlineWidth: 1,
              absoluteFillObject: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
              create: obj => obj,
            };
            export const Icon = component('Icon');
            export const ProviderIcon = component('ProviderIcon');
            export const Modal = Object.assign(component('Modal'), { Content: component('ModalContent') });
            let copy = async () => {};
            export const copyText = text => copy(text);
            export const setCopyText = fn => { copy = fn; };
            let toastHandler = { show() {}, error() {} };
            export const setToastHandler = fn => { toastHandler = fn; };
            export const useToast = () => toastHandler;
            export const Text = component('Text');
            export const View = component('View');
            export const Pressable = component('Pressable');
            export const ScrollView = component('ScrollView');
            export const TextInput = component('TextInput');
            export const SettingsAction = component('SettingsAction');
            export const SettingsCard = component('SettingsCard');
            export const SettingsRow = component('SettingsRow');
            export const SettingsSection = component('SettingsSection');
            export const SettingsSelect = component('SettingsSelect');
            export const SettingsSwitch = component('SettingsSwitch');
            export const FlatList = props => React.createElement(
              'FlatList',
              { data: props.data },
              props.ListHeaderComponent,
              props.data.length
                ? props.data.map(item => React.createElement(React.Fragment, { key: props.keyExtractor(item) }, props.renderItem({ item })))
                : props.ListEmptyComponent
            );

            let state, paseo;
            export const useSettings = () => state;
            export const setSettingsState = value => { state = value; };
            export const usePaseo = () => paseo;
            export const setPaseo = value => { paseo = value; };

            let clientAgents = [];
            const agentListeners = new Set();
            const subscribeAgents = listener => { agentListeners.add(listener); return () => { agentListeners.delete(listener); }; };
            const getClientAgents = () => clientAgents;
            export const setClientAgents = value => { clientAgents = [...value]; for (const listener of agentListeners) listener(); };

            let workspaceSnapshot = null;
            const workspaceListeners = new Set();
            const subscribeWorkspace = listener => { workspaceListeners.add(listener); return () => { workspaceListeners.delete(listener); }; };
            const getWorkspaceSnapshot = () => workspaceSnapshot;
            export const setWorkspaceSnapshot = value => { workspaceSnapshot = value; for (const listener of workspaceListeners) listener(); };

            let layoutState = { panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: true } };
            const layoutListeners = new Set();
            const subscribeLayout = listener => { layoutListeners.add(listener); return () => { layoutListeners.delete(listener); }; };
            const getLayoutState = () => layoutState;
            export const setLayoutState = value => { layoutState = value; for (const listener of layoutListeners) listener(); };
            let layoutOpenHandler = () => ({ tabId: 'opened-tab', paneId: 'main' });
            export const setLayoutOpenHandler = fn => { layoutOpenHandler = fn; };

            let composersList = [];
            const composerListeners = new Set();
            const subscribeComposers = listener => { composerListeners.add(listener); return () => { composerListeners.delete(listener); }; };
            const getComposersList = () => composersList;
            export const setComposers = value => { composersList = [...value]; for (const listener of composerListeners) listener(); };

            export function useComposers() {
              return React.useSyncExternalStore(subscribeComposers, getComposersList, getComposersList);
            }

            export function useWorkspace(ref, selector) {
              const snapshot = React.useSyncExternalStore(subscribeWorkspace, getWorkspaceSnapshot, getWorkspaceSnapshot);
              if (!snapshot) return null;
              const id = typeof ref === 'string' ? ref : ref.id;
              if (snapshot.id !== id) return null;
              return selector ? selector(snapshot) : snapshot;
            }

            export function useWorkspaceLayout(workspaceId, selector) {
              const current = React.useSyncExternalStore(subscribeLayout, getLayoutState, getLayoutState);
              const handle = React.useMemo(() => ({
                workspaceId,
                open: (target, options) => layoutOpenHandler(target, options),
                focus() {},
                close() {},
                move() { return { tabId: 't', paneId: 'p' }; },
                closePane() {},
                explorer: { show() {}, hide() {}, toggle() {} },
                get: () => layoutState,
                subscribe: subscribeLayout,
              }), [workspaceId]);
              return selector ? selector(current) : handle;
            }

            function compareValues(left, right, direction) {
              if (Object.is(left, right)) return 0;
              if (left === null || left === undefined) return 1;
              if (right === null || right === undefined) return -1;
              if (typeof left === 'number' && typeof right === 'number') return (left - right) * direction;
              return String(left).localeCompare(String(right)) * direction;
            }
            export function useAgents(query = {}) {
              const snapshots = React.useSyncExternalStore(subscribeAgents, getClientAgents, getClientAgents);
              const prevRef = React.useRef(Object.freeze([]));
              const items = snapshots.filter(item => {
                if (query.hosts && !query.hosts.includes(item.hostId)) return false;
                return !query.where || query.where(item);
              });
              const order = query.orderBy;
              if (typeof order === 'function') items.sort(order);
              else if (order !== undefined) {
                const field = typeof order === 'object' ? order[0] : order;
                const direction = typeof order === 'object' && order[1] === 'desc' ? -1 : 1;
                items.sort((a, b) => compareValues(a[field], b[field], direction));
              }
              const refs = items.map(item => item.ref);
              const prev = prevRef.current;
              if (prev.length === refs.length && prev.every((item, index) => item === refs[index])) return prev;
              prevRef.current = Object.freeze(refs);
              return prevRef.current;
            }
            export function useAgent(ref, selector) {
              const snapshots = React.useSyncExternalStore(subscribeAgents, getClientAgents, getClientAgents);
              if (!ref) return null;
              const entity = snapshots.find(item => typeof ref === 'string' ? item.id === ref : item.ref.key === ref.key) ?? null;
              return entity !== null && selector ? selector(entity) : entity;
            }
            export function useTabState(tab, schema, defaults) {
              const [value, update] = React.useState(() => {
                const parsed = schema.safeParse(tab.state);
                return parsed.success ? parsed.data : defaults;
              });
              return [value, next => { tab.setState(next); update(next); }];
            }
          `,
        }));
      },
    },
  ],
});

const module = {
  exports: {} as {
    registerFileActivity: typeof import("../../client/runtime").registerFileActivity;
    ActivityView: typeof import("../../client/panel").ActivityView;
    FileActivityPanel: typeof import("../../client/panel").FileActivityPanel;
    WorkspaceFileActivityPanel: typeof import("../../client/workspace").WorkspaceFileActivityPanel;
    formatAgentLabel: typeof import("../../client/workspace").formatAgentLabel;
    selectFocusedAgentId: typeof import("../../client/workspace").selectFocusedAgentId;
    FileActivitySettings: typeof import("../../client/settings").FileActivitySettings;
    Code: typeof import("../../client/code").Code;
    setCopyText(copy: (text: string) => Promise<void>): void;
    setToastHandler(handler: { show(msg: string, opts?: unknown): void; error(msg: string): void }): void;
    setSettingsState(state: SettingsState<typeof preferencesSchema>): void;
    setPaseo(paseo: PluginClientContext["paseo"]): void;
    setClientAgents(agents: readonly PluginAgentSnapshot[]): void;
    setWorkspaceSnapshot(workspace: Partial<PluginWorkspaceSnapshot> | null): void;
    setLayoutState(state: PluginWorkspaceLayoutState): void;
    setLayoutOpenHandler(fn: (target: unknown, options?: unknown) => { tabId: string; paneId: string | null }): void;
    setComposers(composers: readonly Partial<PluginComposer>[]): void;
  },
};

new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(
  require,
  module,
  module.exports,
);

export const {
  registerFileActivity,
  ActivityView,
  FileActivityPanel,
  WorkspaceFileActivityPanel,
  formatAgentLabel,
  selectFocusedAgentId,
  FileActivitySettings,
  Code,
  setCopyText,
  setToastHandler,
  setSettingsState,
  setPaseo,
  setClientAgents,
  setWorkspaceSnapshot,
  setLayoutState,
  setLayoutOpenHandler,
  setComposers,
} = module.exports;

export function workspaceProps(): PluginWorkspacePanelProps {
  return { ...panelProps(), context: "workspace", params: {} };
}

export function panelProps(): PluginAgentPanelProps {
  return {
    host: { id: "host", label: "host" },
    layout: { compact: false, platform: "web" },
    workspaceId: "w",
    context: "agent",
    agentId: "a",
    params: { agentId: "a" },
    revision: 1,
    openScreen() {},
    tab: { id: "tab-1", state: null, setState() {}, setModified() {}, setTitle() {} },
    theme: {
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
    },
  };
}
