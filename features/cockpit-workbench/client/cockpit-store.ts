import type { CockpitWatchEvent } from "../shared/contracts";
import {
  defaultCockpitPreferences,
  type AutoOpenBriefMode,
  type CockpitPreferences,
} from "../shared/settings";
import {
  DEFAULT_COCKPIT_FILTER,
  type CockpitBucket,
  type CockpitFilterState,
} from "../shared/triage";

export interface CockpitModalRequest {
  owner: "sidebar" | "brief";
  kind: "broadcast" | "rename" | "archive-agent" | "archive-workspace";
  agentId?: string;
  agentTitle?: string;
  workspaceId?: string;
  workspaceTitle?: string;
  agentIds?: string[];
}

export interface CockpitClientState {
  readonly installationHostId: string | null;
  readonly watch: CockpitWatchEvent;
  readonly watchStatus: "idle" | "connecting" | "live" | "error";
  readonly watchError: string | null;
  readonly watchReconnectSeq: number;
  readonly preferences: CockpitPreferences;
  readonly lastActiveAgentId: string | null;
  readonly activeWorkspaceKnown: boolean;
  readonly lastActiveWorkspaceId: string | null;
  readonly lastConfirmedWorkspaceId: string | null;
  readonly lastKnownCrossHost: boolean;
  readonly pendingNextUrgentSeq: number;
  readonly filter: CockpitFilterState;
  readonly multiSelectMode: boolean;
  readonly selectedAgentIds: readonly string[];
  readonly collapsedBuckets: readonly CockpitBucket[];
  readonly expandedParentIds: readonly string[];
  readonly expandedWorkspaceIds: readonly string[];
  readonly collapsedActiveWorkspaceIds: readonly string[];
  readonly sidebarMountedCount: number;
  readonly briefMountedCount: number;
  readonly sidebarViewActive: boolean;
  readonly lastPlayedSoundSeq: number;
  readonly rosterCollectorOwnerId: string | null;
  readonly modal: CockpitModalRequest | null;
}

export interface CockpitClientStore {
  getState(): CockpitClientState;
  subscribe(listener: () => void): () => void;
  setInstallationHostId(hostId: string | null): void;
  setPreferences(prefs: CockpitPreferences): void;
  setLastActiveAgentId(agentId: string | null): void;
  setActiveWorkspaceState(known: boolean, workspaceId: string | null, crossHost?: boolean): void;
  setLastActiveWorkspaceId(workspaceId: string | null): void;
  requestNextUrgent(): void;
  consumeNextUrgent(seq: number): boolean;
  applyWatchEvent(event: CockpitWatchEvent): void;
  setWatchStatus(status: CockpitClientState["watchStatus"], error?: string | null): void;
  setFilter(patch: Partial<CockpitFilterState>): void;
  resetFilter(): void;
  toggleMultiSelect(enabled?: boolean): void;
  toggleSelectedAgent(agentId: string): void;
  clearSelectedAgents(): void;
  toggleBucketCollapsed(bucket: CockpitBucket): void;
  toggleParentExpanded(parentId: string): void;
  toggleWorkspaceExpanded(workspaceId: string): void;
  toggleActiveWorkspaceCollapsed(workspaceId: string): void;
  setSidebarViewActive(active: boolean): void;
  mountSidebarView(): () => void;
  mountBriefPanel(): () => void;
  registerRosterCollectorCandidate(id: string): () => void;
  markSoundPlayed(seq: number): boolean;
  openModal(request: CockpitModalRequest): void;
  closeModal(): void;
  reset(): void;
}

const EMPTY_WATCH: CockpitWatchEvent = {
  instanceId: "",
  hostId: null,
  revision: 0,
  ledgers: {},
  soundCue: null,
};

function createInitialState(): CockpitClientState {
  return {
    installationHostId: null,
    watch: EMPTY_WATCH,
    watchStatus: "idle",
    watchError: null,
    watchReconnectSeq: 0,
    preferences: defaultCockpitPreferences,
    lastActiveAgentId: null,
    activeWorkspaceKnown: false,
    lastActiveWorkspaceId: null,
    lastConfirmedWorkspaceId: null,
    lastKnownCrossHost: false,
    pendingNextUrgentSeq: 0,
    filter: DEFAULT_COCKPIT_FILTER,
    multiSelectMode: false,
    selectedAgentIds: [],
    collapsedBuckets: ["snoozed", "dormant"],
    expandedParentIds: [],
    expandedWorkspaceIds: [],
    collapsedActiveWorkspaceIds: [],
    sidebarMountedCount: 0,
    briefMountedCount: 0,
    sidebarViewActive: false,
    lastPlayedSoundSeq: 0,
    rosterCollectorOwnerId: null,
    modal: null,
  };
}

function arePreferencesEqual(left: CockpitPreferences, right: CockpitPreferences): boolean {
  if (left === right) return true;
  return JSON.stringify(left) === JSON.stringify(right);
}

export function createCockpitClientStore(): CockpitClientStore {
  let state: CockpitClientState = createInitialState();
  const listeners = new Set<() => void>();
  const collectorCandidates: string[] = [];

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const update = (next: CockpitClientState) => {
    if (next === state) return;
    state = next;
    emit();
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setInstallationHostId(hostId) {
      if (!hostId || state.installationHostId === hostId) return;
      update({ ...state, installationHostId: hostId });
    },
    setPreferences(preferences) {
      // Compare structurally so multiple mounted surfaces receiving fresh useSettings().values objects
      // NEVER trigger an infinite store emit / React #185 re-render loop!
      if (arePreferencesEqual(state.preferences, preferences)) return;
      update({ ...state, preferences });
    },
    setLastActiveAgentId(lastActiveAgentId) {
      if (state.lastActiveAgentId === lastActiveAgentId) return;
      update({ ...state, lastActiveAgentId });
    },
    setActiveWorkspaceState(activeWorkspaceKnown, lastActiveWorkspaceId, crossHost) {
      // Preserve negative cross-host & last confirmed same-host workspace evidence across Sidebar unmount!
      const lastKnownCrossHost =
        lastActiveWorkspaceId !== null
          ? false
          : crossHost !== undefined
            ? crossHost
            : state.lastKnownCrossHost;
      const lastConfirmedWorkspaceId =
        lastActiveWorkspaceId !== null
          ? lastActiveWorkspaceId
          : lastKnownCrossHost
            ? null
            : state.lastConfirmedWorkspaceId;
      if (
        state.activeWorkspaceKnown === activeWorkspaceKnown &&
        state.lastActiveWorkspaceId === lastActiveWorkspaceId &&
        state.lastConfirmedWorkspaceId === lastConfirmedWorkspaceId &&
        state.lastKnownCrossHost === lastKnownCrossHost
      ) {
        return;
      }
      update({
        ...state,
        activeWorkspaceKnown,
        lastActiveWorkspaceId,
        lastConfirmedWorkspaceId,
        lastKnownCrossHost,
      });
    },
    setLastActiveWorkspaceId(lastActiveWorkspaceId) {
      const activeWorkspaceKnown = lastActiveWorkspaceId !== null;
      const lastKnownCrossHost = lastActiveWorkspaceId !== null ? false : state.lastKnownCrossHost;
      const lastConfirmedWorkspaceId =
        lastActiveWorkspaceId !== null ? lastActiveWorkspaceId : state.lastConfirmedWorkspaceId;
      if (
        state.activeWorkspaceKnown === activeWorkspaceKnown &&
        state.lastActiveWorkspaceId === lastActiveWorkspaceId &&
        state.lastConfirmedWorkspaceId === lastConfirmedWorkspaceId &&
        state.lastKnownCrossHost === lastKnownCrossHost
      ) {
        return;
      }
      update({
        ...state,
        activeWorkspaceKnown,
        lastActiveWorkspaceId,
        lastConfirmedWorkspaceId,
        lastKnownCrossHost,
      });
    },
    requestNextUrgent() {
      update({ ...state, pendingNextUrgentSeq: state.pendingNextUrgentSeq + 1 });
    },
    consumeNextUrgent(seq) {
      if (state.pendingNextUrgentSeq === 0 || state.pendingNextUrgentSeq !== seq) return false;
      update({ ...state, pendingNextUrgentSeq: 0 });
      return true;
    },
    applyWatchEvent(event) {
      const nextHostId = state.installationHostId ?? event.hostId ?? null;
      const sameInstance =
        state.watch.instanceId.length > 0 && event.instanceId === state.watch.instanceId;
      // Enforce monotonic revision within the SAME server instance regardless of transient error status (P1-10);
      // a fresh server instanceId (after daemon/plugin restart) cleanly resets the revision floor!
      if (sameInstance && event.revision < state.watch.revision) {
        if (nextHostId !== state.installationHostId) {
          update({ ...state, installationHostId: nextHostId });
        }
        return;
      }
      const nextSoundSeq = sameInstance ? state.lastPlayedSoundSeq : 0;
      // Bump watchReconnectSeq ONLY when recovering from an error/disconnected state (P1-6),
      // so normal watch updates never reset auto-read dwell timers while failed auto-reads retry cleanly!
      const recoveredFromError = state.watchStatus === "error";
      update({
        ...state,
        installationHostId: nextHostId,
        watch: event,
        watchStatus: "live",
        watchError: null,
        watchReconnectSeq: recoveredFromError
          ? state.watchReconnectSeq + 1
          : state.watchReconnectSeq,
        lastPlayedSoundSeq: nextSoundSeq,
      });
    },
    setWatchStatus(watchStatus, watchError = null) {
      if (state.watchStatus === watchStatus && state.watchError === watchError) return;
      update({ ...state, watchStatus, watchError });
    },
    setFilter(patch) {
      update({ ...state, filter: { ...state.filter, ...patch } });
    },
    resetFilter() {
      update({ ...state, filter: DEFAULT_COCKPIT_FILTER });
    },
    toggleMultiSelect(enabled) {
      const next = enabled ?? !state.multiSelectMode;
      update({
        ...state,
        multiSelectMode: next,
        selectedAgentIds: next ? state.selectedAgentIds : [],
      });
    },
    toggleSelectedAgent(agentId) {
      const exists = state.selectedAgentIds.includes(agentId);
      const nextIds = exists
        ? state.selectedAgentIds.filter((id) => id !== agentId)
        : state.selectedAgentIds.length < 20
          ? [...state.selectedAgentIds, agentId]
          : state.selectedAgentIds;
      update({ ...state, selectedAgentIds: nextIds });
    },
    clearSelectedAgents() {
      if (state.selectedAgentIds.length === 0) return;
      update({ ...state, selectedAgentIds: [] });
    },
    toggleBucketCollapsed(bucket) {
      const exists = state.collapsedBuckets.includes(bucket);
      update({
        ...state,
        collapsedBuckets: exists
          ? state.collapsedBuckets.filter((b) => b !== bucket)
          : [...state.collapsedBuckets, bucket],
      });
    },
    toggleParentExpanded(parentId) {
      const exists = state.expandedParentIds.includes(parentId);
      update({
        ...state,
        expandedParentIds: exists
          ? state.expandedParentIds.filter((id) => id !== parentId)
          : [...state.expandedParentIds, parentId],
      });
    },
    toggleWorkspaceExpanded(workspaceId) {
      const exists = state.expandedWorkspaceIds.includes(workspaceId);
      update({
        ...state,
        expandedWorkspaceIds: exists
          ? state.expandedWorkspaceIds.filter((id) => id !== workspaceId)
          : [...state.expandedWorkspaceIds, workspaceId],
      });
    },
    toggleActiveWorkspaceCollapsed(workspaceId) {
      const exists = state.collapsedActiveWorkspaceIds.includes(workspaceId);
      update({
        ...state,
        collapsedActiveWorkspaceIds: exists
          ? state.collapsedActiveWorkspaceIds.filter((id) => id !== workspaceId)
          : [...state.collapsedActiveWorkspaceIds, workspaceId],
      });
    },
    setSidebarViewActive(sidebarViewActive) {
      if (state.sidebarViewActive === sidebarViewActive) return;
      update({ ...state, sidebarViewActive });
    },
    mountSidebarView() {
      update({ ...state, sidebarMountedCount: state.sidebarMountedCount + 1 });
      let unmounted = false;
      return () => {
        if (unmounted) return;
        unmounted = true;
        update({
          ...state,
          sidebarMountedCount: Math.max(0, state.sidebarMountedCount - 1),
        });
      };
    },
    mountBriefPanel() {
      update({ ...state, briefMountedCount: state.briefMountedCount + 1 });
      let unmounted = false;
      return () => {
        if (unmounted) return;
        unmounted = true;
        update({
          ...state,
          briefMountedCount: Math.max(0, state.briefMountedCount - 1),
        });
      };
    },
    registerRosterCollectorCandidate(id) {
      if (!collectorCandidates.includes(id)) {
        collectorCandidates.push(id);
      }
      const nextOwner = collectorCandidates[0] ?? null;
      if (state.rosterCollectorOwnerId !== nextOwner) {
        update({ ...state, rosterCollectorOwnerId: nextOwner });
      }
      return () => {
        const idx = collectorCandidates.indexOf(id);
        if (idx >= 0) collectorCandidates.splice(idx, 1);
        const replacement = collectorCandidates[0] ?? null;
        if (state.rosterCollectorOwnerId !== replacement) {
          update({ ...state, rosterCollectorOwnerId: replacement });
        }
      };
    },
    markSoundPlayed(seq) {
      if (seq <= state.lastPlayedSoundSeq) return false;
      state = { ...state, lastPlayedSoundSeq: seq };
      return true;
    },
    openModal(modal) {
      update({ ...state, modal });
    },
    closeModal() {
      if (!state.modal) return;
      update({ ...state, modal: null });
    },
    reset() {
      collectorCandidates.length = 0;
      state = createInitialState();
      emit();
    },
  };
}

/**
 * Pure decision function for Right Explorer Brief auto-open behavior:
 * - "urgent_only": open on decision / alert regardless of current Explorer state
 * - "when_collapsed": open on ANY agent click ONLY when Explorer is currently collapsed; keep existing Explorer untouched if already visible!
 * - "always": always open & reveal Brief on agent click
 * - "manual": never auto-open Explorer
 */
export function shouldAutoOpenBrief(input: {
  mode: AutoOpenBriefMode;
  bucket: CockpitBucket;
  explorerVisible: boolean;
}): boolean {
  switch (input.mode) {
    case "manual":
      return false;
    case "always":
      return true;
    case "urgent_only":
      return input.bucket === "decision" || input.bucket === "alert";
    case "when_collapsed":
      return !input.explorerVisible;
  }
}

export function isCockpitAutoReadActive(state: CockpitClientState): boolean {
  return state.sidebarMountedCount > 0 || state.sidebarViewActive || state.briefMountedCount > 0;
}
