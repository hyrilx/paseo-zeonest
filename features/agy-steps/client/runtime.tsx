import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import type { TimelineMode } from "../shared/settings";
import {
  extractStepsFromToolCall,
  formatPillPresentation,
  matchesProvider,
  summarizeSteps,
  type StepItem,
} from "../shared/steps";
import { observePreferences } from "./preferences";
import { createStepsStore, type StepsStore } from "./store";
import { TaskListPopover } from "./task-list-popover";
import { createStepsTimelineTransformer, stepsTimelineRenderer } from "./timeline";
import type { Agent, AgentSnapshot, Paseo, TimelineMessage } from "./types";

const MAX_AGENTS = 32;
const PAGE_SIZE = 100;
const MAX_HISTORY_PAGES = 10;
const MAX_BUFFER = 256;
const MAX_READS = 4;
const RETRY_MS = 2000;

type Directory = Awaited<ReturnType<Paseo["agents"]["list"]>>["subscription"];
interface BufferedSteps {
  steps: readonly StepItem[];
  seq?: number;
}

interface Watch {
  id: string;
  workspaceId: string;
  provider: string;
  agent: Agent;
  source: StepsStore;
  registration?: PluginButtonRegistration;
  pillKey: string;
  subscription?: ReturnType<Agent["timeline"]["subscribe"]>;
  retry?: ReturnType<typeof setTimeout>;
  generation: number;
  observation: number;
  ready: boolean;
  fetching: boolean;
  again: boolean;
  epoch: string | null;
  lastSeq: number;
  stepsSeq: number | null;
  steps: readonly StepItem[];
  buffer: BufferedSteps[];
  loading: boolean;
  warning: string;
  error: boolean;
}

export function startAgySteps(client: PluginClientContext) {
  const knownAgents = new Map<string, AgentSnapshot>();
  const watches = new Map<string, Watch>();
  const pending = new Set<Watch>();
  const releases = new Set<Promise<void>>();
  let stopped = false;
  let reads = 0;
  let directory: Directory;
  let unobserve: (() => void) | undefined;
  let attempt: AbortController | undefined;
  let directoryRetry: ReturnType<typeof setTimeout> | undefined;
  let currentTimelineMode: TimelineMode = "raw";

  const removeRenderer = client.addTimelineRenderer(stepsTimelineRenderer);
  let removeTransformer: (() => void | Promise<void>) | undefined;

  function syncTransformer(mode: TimelineMode) {
    if (stopped) return;
    const prev = removeTransformer;
    removeTransformer = undefined;
    if (prev) {
      try {
        void Promise.resolve(prev()).catch(() => {});
      } catch {
        // Ignore cleanup errors from previous registration.
      }
    }
    if (mode === "raw") return;
    removeTransformer = client.addTimelineTransformer(
      createStepsTimelineTransformer(() => configuration.source.get().values.timelineMode),
    );
  }

  const configuration = observePreferences(client, () => {
    if (stopped) return;
    const nextPrefs = configuration.source.get().values;
    if (nextPrefs.timelineMode !== currentTimelineMode) {
      currentTimelineMode = nextPrefs.timelineMode;
      syncTransformer(currentTimelineMode);
    }
    syncDirectoryScope();
    for (const watch of watches.values()) publish(watch);
  });

  currentTimelineMode = configuration.source.get().values.timelineMode;
  syncTransformer(currentTimelineMode);

  const active = (watch: Watch) => !stopped && watches.get(watch.id) === watch;

  const release = (value: { release(): Promise<void> } | undefined) => {
    if (!value) return;
    const task = Promise.resolve()
      .then(() => value.release())
      .catch(() => console.warn("[agy-steps] Could not release subscription."));
    releases.add(task);
    void task.then(() => releases.delete(task));
  };

  function reconcilePill(watch: Watch) {
    if (!active(watch)) return;
    const prefs = configuration.source.get().values;
    const summary = summarizeSteps(watch.steps);
    const shouldShow =
      watch.steps.length > 0 && !(prefs.hideWhenAllDone && summary.isAllFinished && !watch.error);

    if (!shouldShow) {
      if (watch.registration) {
        watch.registration.remove();
        watch.registration = undefined;
        watch.pillKey = "";
      }
      return;
    }

    const presentation = formatPillPresentation(watch.steps, prefs.pillStyle, watch.error);
    const key = `${presentation.icon}|${presentation.label}|${presentation.title}`;

    if (watch.registration) {
      if (watch.pillKey !== key) {
        watch.pillKey = key;
        watch.registration.update(presentation);
      }
      return;
    }

    const id = watch.id;
    const Content = (props: PluginButtonContentProps) => (
      <TaskListPopover
        {...props}
        source={watch.source}
        configuration={configuration.source}
        reloadPreferences={() => {
          void configuration.refresh();
        }}
        retry={() => {
          const current = watches.get(id);
          if (current) attach(current);
        }}
      />
    );

    watch.pillKey = key;
    watch.registration = client.addComposerPill({
      id: `agy-steps-${id}`,
      workspaceId: watch.workspaceId,
      agentId: id,
      button: {
        ...presentation,
        behavior: { kind: "popover", Content },
      },
    });
  }

  function publish(watch: Watch) {
    if (!active(watch)) return;
    watch.source.set({
      steps: watch.steps,
      status: watch.error ? "error" : watch.loading ? "loading" : "ready",
      warning: watch.warning,
      removed: false,
    });
    reconcilePill(watch);
  }

  function invalidate(watch: Watch, epoch: string | null = null, keepSteps = false) {
    watch.generation++;
    watch.epoch = epoch;
    watch.lastSeq = -1;
    watch.buffer = [];
    if (!keepSteps) {
      watch.steps = [];
      watch.stepsSeq = null;
    }
    watch.loading = true;
    watch.error = false;
    watch.warning = "";
    publish(watch);
  }

  function forget(watch: Watch) {
    watches.delete(watch.id);
    pending.delete(watch);
    clearTimeout(watch.retry);
    release(watch.subscription);
    watch.subscription = undefined;
    if (watch.registration) {
      watch.registration.remove();
      watch.registration = undefined;
      watch.pillKey = "";
    }
    watch.source.set({
      steps: watch.steps,
      status: "ready",
      warning: "",
      removed: true,
    });
  }

  function fail(watch: Watch) {
    if (!active(watch)) return;
    watch.generation++;
    watch.observation++;
    watch.ready = false;
    watch.loading = false;
    watch.error = true;
    watch.warning = "连接或历史读取失败，当前步骤可能不是最新状态，恢复后将自动重连。";
    release(watch.subscription);
    watch.subscription = undefined;
    pending.delete(watch);
    publish(watch);
    clearTimeout(watch.retry);
    watch.retry = setTimeout(() => attach(watch), RETRY_MS);
  }

  function request(watch: Watch) {
    if (!active(watch) || !watch.ready) return;
    if (watch.fetching) {
      watch.again = true;
      return;
    }
    pending.add(watch);
    pump();
  }

  async function fetchHistory(watch: Watch) {
    const generation = watch.generation;
    let cursor: Awaited<ReturnType<Agent["timeline"]["refetch"]>>["startCursor"] = null;
    let highSeq = -1;
    let foundSteps: readonly StepItem[] | null = null;
    let foundSeq: number | null = null;

    for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
      const response = await watch.agent.timeline.refetch({
        direction: cursor ? "before" : "tail",
        ...(cursor ? { cursor } : {}),
        limit: PAGE_SIZE,
        projection: "canonical",
      });
      if (!active(watch) || generation !== watch.generation) return;
      if (response.error || response.agentId !== watch.id) {
        throw new Error("Invalid agy-steps history response");
      }
      if (watch.epoch !== null && response.epoch !== watch.epoch) {
        invalidate(watch, response.epoch, true);
        watch.again = true;
        return;
      }
      watch.epoch = response.epoch;
      if (response.staleCursor || response.gap) {
        throw new Error("agy-steps history has a gap");
      }

      for (let i = response.entries.length - 1; i >= 0; i--) {
        const entry = response.entries[i]!;
        if (entry.seqEnd > highSeq) highSeq = entry.seqEnd;
        if (foundSteps === null) {
          const extracted = extractStepsFromToolCall(entry.item);
          if (extracted) {
            foundSteps = extracted.steps;
            foundSeq = entry.seqEnd;
          }
        }
      }

      if (foundSteps !== null) break;
      if (!response.hasOlder) break;
      if (
        !response.startCursor ||
        response.startCursor.epoch !== response.epoch ||
        (cursor && response.startCursor.seq >= cursor.seq)
      ) {
        break;
      }
      cursor = response.startCursor;
    }

    if (!active(watch) || generation !== watch.generation) return;

    let resolvedSteps: readonly StepItem[] = foundSteps ?? [];
    let resolvedSeq: number | null = foundSeq;

    for (const record of watch.buffer) {
      if (record.seq !== undefined && record.seq <= highSeq) continue;
      resolvedSteps = record.steps;
      resolvedSeq = record.seq ?? null;
      if (record.seq !== undefined) highSeq = record.seq;
    }

    watch.steps = resolvedSteps;
    watch.stepsSeq = resolvedSeq;
    if (highSeq > watch.lastSeq) watch.lastSeq = highSeq;
    watch.buffer = [];
    watch.loading = false;
    watch.error = false;
    watch.warning = "";
    publish(watch);
  }

  function pump() {
    if (stopped) return;
    while (reads < MAX_READS && pending.size) {
      const watch = pending.values().next().value!;
      pending.delete(watch);
      if (!active(watch) || !watch.ready) continue;
      watch.fetching = true;
      watch.again = false;
      reads++;
      const generation = watch.generation;
      void fetchHistory(watch)
        .catch(() => {
          if (active(watch) && watch.generation === generation) fail(watch);
        })
        .finally(() => {
          reads--;
          watch.fetching = false;
          if (watch.again) request(watch);
          pump();
        });
    }
  }

  function receive(watch: Watch, message: TimelineMessage) {
    if (!active(watch) || message.agentId !== watch.id || watch.error) return;
    const { event } = message;

    if (event.type === "error") {
      fail(watch);
      return;
    }

    if (event.type === "replacement" || event.type === "subscription_restored") {
      invalidate(watch, event.type === "replacement" ? event.epoch : null, true);
      request(watch);
      return;
    }

    if (event.type === "rewind") {
      const retired =
        watch.loading ||
        watch.stepsSeq === null ||
        (watch.stepsSeq >= event.retireFromSeq && watch.stepsSeq < event.seq);
      if (retired) {
        invalidate(watch, event.epoch, true);
        request(watch);
      }
      return;
    }

    const epoch = "epoch" in message ? message.epoch : undefined;
    if (epoch && watch.epoch !== null && epoch !== watch.epoch) {
      invalidate(watch, epoch, true);
      request(watch);
    } else if (epoch) {
      watch.epoch = epoch;
    }

    const seq = "seq" in message ? message.seq : undefined;
    if (event.type === "timeline" && seq !== undefined) {
      if (seq <= watch.lastSeq) return;
      watch.lastSeq = seq;
    }

    if (event.type === "timeline") {
      const extracted = extractStepsFromToolCall(event.item);
      if (!extracted) return;

      if (watch.loading) {
        watch.buffer.push({ steps: extracted.steps, seq });
        if (watch.buffer.length > MAX_BUFFER) watch.buffer.shift();
        // Surface live steps right away while history settles, then reconcile once backfill completes.
        watch.steps = extracted.steps;
        watch.stepsSeq = seq ?? null;
        publish(watch);
      } else {
        watch.steps = extracted.steps;
        watch.stepsSeq = seq ?? null;
        publish(watch);
      }
    }
  }

  function attach(watch: Watch) {
    if (!active(watch)) return;
    clearTimeout(watch.retry);
    release(watch.subscription);
    watch.subscription = undefined;
    watch.ready = false;
    invalidate(watch, null, true);
    const observation = ++watch.observation;
    try {
      const subscription = watch.agent.timeline.subscribe((message) => {
        if (watch.observation === observation) receive(watch, message);
      });
      if (!active(watch) || watch.observation !== observation) {
        release(subscription);
        return;
      }
      watch.subscription = subscription;
      void subscription.ready
        .then(() => {
          if (active(watch) && watch.observation === observation) {
            watch.ready = true;
            request(watch);
          }
        })
        .catch(() => {
          if (active(watch) && watch.observation === observation) fail(watch);
        });
    } catch {
      fail(watch);
    }
  }

  function ensure(agent: AgentSnapshot) {
    if (stopped) return;
    const scope = configuration.source.get().values.providerScope;
    const existing = watches.get(agent.id);
    const eligible = !agent.archivedAt && Boolean(agent.workspaceId) && matchesProvider(agent.provider, scope);

    if (!eligible) {
      if (existing) forget(existing);
      return;
    }

    const workspaceId = agent.workspaceId!;
    if (existing?.workspaceId === workspaceId && existing.provider === agent.provider) {
      watches.delete(agent.id);
      watches.set(agent.id, existing);
      return;
    }
    if (existing) forget(existing);
    if (watches.size >= MAX_AGENTS) forget(watches.values().next().value!);

    const watch: Watch = {
      id: agent.id,
      workspaceId,
      provider: agent.provider,
      agent: client.paseo.agents.ref(agent),
      source: createStepsStore(),
      pillKey: "",
      generation: 0,
      observation: 0,
      ready: false,
      fetching: false,
      again: false,
      epoch: null,
      lastSeq: -1,
      stepsSeq: null,
      steps: [],
      buffer: [],
      loading: true,
      warning: "",
      error: false,
    };
    watches.set(agent.id, watch);
    attach(watch);
  }

  function syncDirectoryScope() {
    const scope = configuration.source.get().values.providerScope;
    const eligible = [...knownAgents.values()]
      .filter((agent) => !agent.archivedAt && Boolean(agent.workspaceId) && matchesProvider(agent.provider, scope))
      .slice(0, MAX_AGENTS);

    for (const watch of [...watches.values()]) {
      if (
        !eligible.some(
          (agent) =>
            agent.id === watch.id &&
            agent.workspaceId === watch.workspaceId &&
            agent.provider === watch.provider,
        )
      ) {
        forget(watch);
      }
    }
    for (const agent of eligible) {
      if (!watches.has(agent.id)) ensure(agent);
    }
  }

  function disconnectDirectory() {
    attempt?.abort();
    attempt = undefined;
    unobserve?.();
    unobserve = undefined;
    release(directory);
    directory = undefined;
  }

  function recoverDirectory() {
    if (stopped || directoryRetry !== undefined) return;
    disconnectDirectory();
    for (const watch of watches.values()) {
      fail(watch);
      clearTimeout(watch.retry);
    }
    console.warn("[agy-steps] Agent directory unavailable; retrying.");
    directoryRetry = setTimeout(() => {
      directoryRetry = undefined;
      void connectDirectory();
    }, RETRY_MS);
  }

  async function connectDirectory() {
    if (stopped) return;
    const current = new AbortController();
    attempt = current;
    try {
      const result = await client.paseo.agents.list({
        scope: "active",
        sort: [{ key: "updated_at", direction: "desc" }],
        page: { limit: MAX_AGENTS },
        subscribe: {},
        signal: current.signal,
      });
      if (stopped || attempt !== current) {
        release(result.subscription);
        return;
      }
      directory = result.subscription;
      if (!directory) throw new Error("Missing agy-steps directory subscription");
      const stop = directory.subscribe({
        snapshot(snapshot) {
          if (stopped || attempt !== current) return;
          knownAgents.clear();
          const scope = configuration.source.get().values.providerScope;
          const agents = snapshot.entries
            .map(({ agent }) => agent)
            .filter((agent) => !agent.archivedAt && Boolean(agent.workspaceId))
            .slice(0, MAX_AGENTS);
          for (const agent of agents) knownAgents.set(agent.id, agent);

          const eligible = agents.filter((agent) => matchesProvider(agent.provider, scope));
          for (const watch of [...watches.values()]) {
            if (
              !eligible.some(
                (agent) =>
                  agent.id === watch.id &&
                  agent.workspaceId === watch.workspaceId &&
                  agent.provider === watch.provider,
              )
            ) {
              forget(watch);
            } else {
              attach(watch);
            }
          }
          for (const agent of eligible) ensure(agent);
        },
        update(message) {
          if (stopped || attempt !== current || message.type !== "agent_update") return;
          if (message.payload.kind === "upsert") {
            const agent = message.payload.agent;
            if (agent.archivedAt || !agent.workspaceId) {
              knownAgents.delete(agent.id);
            } else {
              knownAgents.set(agent.id, agent);
            }
            ensure(agent);
          } else {
            knownAgents.delete(message.payload.agentId);
            const watch = watches.get(message.payload.agentId);
            if (watch) forget(watch);
          }
        },
        error() {
          if (attempt === current) recoverDirectory();
        },
      });
      if (stopped || attempt !== current) stop();
      else unobserve = stop;
    } catch {
      if (!stopped && attempt === current) recoverDirectory();
    }
  }

  void connectDirectory();

  return async () => {
    if (stopped) return;
    stopped = true;
    configuration.stop();
    clearTimeout(directoryRetry);
    disconnectDirectory();
    for (const watch of [...watches.values()]) forget(watch);
    knownAgents.clear();
    pending.clear();
    const transformerCleanup = removeTransformer;
    removeTransformer = undefined;
    if (transformerCleanup) {
      await Promise.resolve(transformerCleanup()).catch(() => {});
    }
    await Promise.resolve(removeRenderer()).catch(() => {});
    await Promise.all([...releases]);
  };
}
