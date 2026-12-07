import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type {
  PluginButtonContentProps,
  PluginClientContext,
  PluginComposerPillContribution,
  PluginTimelineRendererContribution,
  PluginTimelineTransformerContribution,
  SettingsState,
} from "@getpaseo/plugin/client";
import type { ReactElement } from "react";
import { preferencesSchema } from "../../shared/settings";
import type { StepItem } from "../../shared/steps";
import type { PreferencesStore } from "../../client/preferences";
import type { StepsStore } from "../../client/store";
import type { AgentSnapshot, TimelineItem, TimelineMessage, TimelinePage } from "../../client/types";

const require = createRequire(import.meta.url);
const compiled = await build({
  stdin: {
    contents: `
      export { startAgySteps } from './runtime';
      export { TaskListPopover } from './task-list-popover';
      export { StepsTimelineCard, createStepsTimelineTransformer, stepsTimelineRenderer } from './timeline';
      export { AgyStepsSettings } from './settings';
      export { setSettingsState } from '@getpaseo/plugin/client';
      export { setCopyHandler } from '@getpaseo/plugin/client/ui';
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
            const component = (name) => (props) => React.createElement(name, props, props.children);
            export const Text = component('Text');
            export const View = component('View');
            export const Pressable = component('Pressable');
            export const ScrollView = component('ScrollView');
            export const Icon = component('Icon');
            export const SettingsAction = component('SettingsAction');
            export const SettingsCard = component('SettingsCard');
            export const SettingsRow = component('SettingsRow');
            export const SettingsSection = component('SettingsSection');
            export const SettingsSelect = component('SettingsSelect');
            export const SettingsSwitch = component('SettingsSwitch');
            let settingsState;
            let copyHandler = async () => {};
            export const useSettings = () => settingsState;
            export const setSettingsState = (value) => { settingsState = value; };
            export const copyText = (text) => copyHandler(text);
            export const setCopyHandler = (fn) => { copyHandler = fn; };
          `,
        }));
      },
    },
  ],
});

const mod = {
  exports: {} as {
    startAgySteps: typeof import("../../client/runtime").startAgySteps;
    TaskListPopover: typeof import("../../client/task-list-popover").TaskListPopover;
    StepsTimelineCard: typeof import("../../client/timeline").StepsTimelineCard;
    createStepsTimelineTransformer: typeof import("../../client/timeline").createStepsTimelineTransformer;
    stepsTimelineRenderer: typeof import("../../client/timeline").stepsTimelineRenderer;
    AgyStepsSettings: typeof import("../../client/settings").AgyStepsSettings;
    setSettingsState(state: SettingsState<typeof preferencesSchema>): void;
    setCopyHandler(fn: (text: string) => Promise<void>): void;
  },
};

new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, mod, mod.exports);

export const {
  startAgySteps,
  TaskListPopover,
  StepsTimelineCard,
  createStepsTimelineTransformer,
  stepsTimelineRenderer,
  AgyStepsSettings,
  setSettingsState,
  setCopyHandler,
} = mod.exports;

export const hostProps: PluginButtonContentProps = {
  host: { id: "host", label: "host" },
  layout: { compact: false, platform: "web" },
  context: "agent",
  agentId: "a",
  workspaceId: "w",
  close() {},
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

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export const agent = (id = "a", workspaceId = "w", provider = "antigravity"): AgentSnapshot =>
  ({ id, workspaceId, provider, archivedAt: null } as unknown as AgentSnapshot);

export const entry = (item: TimelineItem, seq: number, turnId = "history") => ({
  item,
  turnId,
  seqStart: seq,
  seqEnd: seq,
  provider: "antigravity",
  timestamp: "2026-12-07T00:00:00.000Z",
  sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
  collapsed: [],
});

export function page(entries: ReturnType<typeof entry>[] = [], overrides: Partial<TimelinePage> = {}): TimelinePage {
  return {
    agentId: "a",
    agent: null,
    requestId: "r",
    direction: "tail",
    projection: "canonical",
    epoch: "e",
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq: 0, maxSeq: entries.at(-1)?.seqEnd ?? 0, nextSeq: 1 },
    startCursor: entries.length ? { epoch: "e", seq: entries[0]!.seqStart } : null,
    endCursor: null,
    hasOlder: false,
    hasNewer: false,
    entries,
    error: null,
    ...overrides,
  };
}

export function message(
  event: TimelineMessage["event"],
  seq?: number,
  agentId = "a",
  epoch = "e",
): TimelineMessage {
  return { agentId, event, seq, epoch, timestamp: "2026-12-07T00:00:00.000Z" } as TimelineMessage;
}

export function stepsToolItem(
  steps: readonly StepItem[],
  options: { callId?: string; name?: string; status?: "running" | "completed" | "failed" | "canceled" } = {},
): TimelineItem {
  const { callId = "call_steps", name = "update_steps", status = "completed" } = options;
  return {
    type: "tool_call",
    callId,
    name,
    status,
    error: status === "failed" ? "tool failed" : null,
    detail: { type: "unknown", input: { steps }, output: null },
  } as TimelineItem;
}

export interface Pill {
  contribution: PluginComposerPillContribution;
  label: string;
  title: string;
  icon: unknown;
  removed: number;
  updates: number;
  source(): StepsStore;
  configuration(): PreferencesStore;
  reloadPreferences(): void;
  retry(): void;
}

type Observer = {
  snapshot(value: { entries: { agent: AgentSnapshot }[] }): void;
  update(message: unknown): void;
  error(error: Error): void;
};

export function fakeHost(initial = [agent()]) {
  const pills: Pill[] = [];
  const transformers: { contribution: PluginTimelineTransformerContribution; removed: number }[] = [];
  const renderers: { contribution: PluginTimelineRendererContribution; removed: number }[] = [];
  const handlers = new Map<string, ((message: TimelineMessage) => void)[]>();
  const fetches: { id: string; options: unknown }[] = [];
  const released: string[] = [];
  const ready = new Map<string, Promise<void>>();
  let observer!: Observer;
  let current = initial;
  let directoryReleases = 0;
  let unobserves = 0;
  let settingsRead: () => Promise<unknown> = async () => ({
    status: "ready",
    values: preferencesSchema.parse({}),
    revision: "r1",
  });
  let settingsReads = 0;
  let read: (id: string, options: unknown) => Promise<TimelinePage> = async (id) => page([], { agentId: id });

  const directory = {
    subscribe(value: Observer) {
      observer = value;
      observer.snapshot({ entries: current.map((item) => ({ agent: item })) });
      return () => {
        unobserves++;
      };
    },
    async release() {
      directoryReleases++;
    },
  };

  const client = {
    rpc: async () => {
      settingsReads++;
      return settingsRead();
    },
    paseo: {
      agents: {
        list: async () => ({ entries: current.map((item) => ({ agent: item })), subscription: directory }),
        ref: (snapshot: AgentSnapshot) => ({
          timeline: {
            subscribe(handler: (message: TimelineMessage) => void) {
              handlers.set(snapshot.id, [...(handlers.get(snapshot.id) ?? []), handler]);
              return {
                ready: ready.get(snapshot.id) ?? Promise.resolve(),
                async release() {
                  released.push(snapshot.id);
                },
              };
            },
            refetch: async (options: unknown) => {
              fetches.push({ id: snapshot.id, options });
              return read(snapshot.id, options);
            },
          },
        }),
      },
    },
    addComposerPill(contribution: PluginComposerPillContribution) {
      const get = () => {
        if (contribution.button.behavior.kind !== "popover") throw new Error("Expected popover");
        const Content = contribution.button.behavior.Content as (
          props: PluginButtonContentProps,
        ) => ReactElement<{
          source: StepsStore;
          configuration: PreferencesStore;
          reloadPreferences(): void;
          retry(): void;
        }>;
        return Content(hostProps).props;
      };
      const pill: Pill = {
        contribution,
        label: String(contribution.button.label),
        title: String(contribution.button.title),
        icon: contribution.button.icon,
        removed: 0,
        updates: 0,
        source: () => get().source,
        configuration: () => get().configuration,
        reloadPreferences: () => get().reloadPreferences(),
        retry: () => get().retry(),
      };
      pills.push(pill);
      return {
        update(patch: { label?: string; title?: string; icon?: unknown }) {
          pill.updates++;
          if (patch.label !== undefined) pill.label = patch.label;
          if (patch.title !== undefined) pill.title = patch.title;
          if (patch.icon !== undefined) pill.icon = patch.icon;
        },
        remove() {
          pill.removed++;
        },
      };
    },
    addTimelineTransformer(contribution: PluginTimelineTransformerContribution) {
      const record = { contribution, removed: 0 };
      transformers.push(record);
      return () => {
        record.removed++;
      };
    },
    addTimelineRenderer(contribution: PluginTimelineRendererContribution) {
      const record = { contribution, removed: 0 };
      renderers.push(record);
      return () => {
        record.removed++;
      };
    },
  } as unknown as PluginClientContext;

  return {
    client,
    pills,
    transformers,
    renderers,
    handlers,
    fetches,
    released,
    ready,
    directory,
    setRead(value: typeof read) {
      read = value;
    },
    setSettingsRead(value: typeof settingsRead) {
      settingsRead = value;
    },
    get settingsReads() {
      return settingsReads;
    },
    emit(value: TimelineMessage) {
      handlers.get(value.agentId)?.at(-1)?.(value);
    },
    snapshot(agents: AgentSnapshot[]) {
      current = agents;
      observer.snapshot({ entries: agents.map((item) => ({ agent: item })) });
    },
    update(snapshot: AgentSnapshot) {
      observer.update({ type: "agent_update", payload: { kind: "upsert", agent: snapshot } });
    },
    remove(id: string) {
      observer.update({ type: "agent_update", payload: { kind: "remove", agentId: id } });
    },
    directoryError() {
      observer.error(new Error("offline"));
    },
    get directoryReleases() {
      return directoryReleases;
    },
    get unobserves() {
      return unobserves;
    },
  };
}
