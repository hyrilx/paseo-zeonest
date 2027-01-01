import {
  useAgent,
  useAgents,
  useProject,
  useProjects,
  useWorkspace,
  useWorkspaces,
  type AgentRef,
  type ProjectRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { memo, useEffect, useMemo, useSyncExternalStore } from "react";
import type { RosterAgent, RosterProject, RosterWorkspace } from "../shared/triage";

export interface SingleHostRosterSnapshot {
  readonly agents: readonly RosterAgent[];
  readonly workspaces: readonly RosterWorkspace[];
  readonly projects: readonly RosterProject[];
  readonly agentRefsById: ReadonlyMap<string, AgentRef>;
  readonly workspaceRefsById: ReadonlyMap<string, WorkspaceRef>;
}

const EMPTY_ROSTER: SingleHostRosterSnapshot = {
  agents: [],
  workspaces: [],
  projects: [],
  agentRefsById: new Map(),
  workspaceRefsById: new Map(),
};

export interface RosterBus {
  getSnapshot(): SingleHostRosterSnapshot;
  subscribe(listener: () => void): () => void;
  setAgentRef(id: string, ref: AgentRef): void;
  setWorkspaceRef(id: string, ref: WorkspaceRef): void;
  upsertAgent(id: string, snap: RosterAgent | null): void;
  upsertWorkspace(id: string, snap: RosterWorkspace | null): void;
  upsertProject(id: string, snap: RosterProject | null): void;
  prune(agentIds: Set<string>, workspaceIds: Set<string>, projectIds: Set<string>): void;
  setActiveHost(hostId: string | null): void;
  clear(): void;
}

export function createRosterBus(): RosterBus {
  const agentsMap = new Map<string, RosterAgent>();
  const workspacesMap = new Map<string, RosterWorkspace>();
  const projectsMap = new Map<string, RosterProject>();
  const agentRefsById = new Map<string, AgentRef>();
  const workspaceRefsById = new Map<string, WorkspaceRef>();

  let snapshot: SingleHostRosterSnapshot = EMPTY_ROSTER;
  const listeners = new Set<() => void>();

  const publish = () => {
    snapshot = {
      agents: Array.from(agentsMap.values()),
      workspaces: Array.from(workspacesMap.values()),
      projects: Array.from(projectsMap.values()),
      agentRefsById: new Map(agentRefsById),
      workspaceRefsById: new Map(workspaceRefsById),
    };
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setAgentRef(id, ref) {
      agentRefsById.set(id, ref);
    },
    setWorkspaceRef(id, ref) {
      workspaceRefsById.set(id, ref);
    },
    upsertAgent(id, snap) {
      const prev = agentsMap.get(id);
      if (snap === null) {
        if (prev) {
          agentsMap.delete(id);
          publish();
        }
        return;
      }
      if (
        prev &&
        prev.status === snap.status &&
        prev.title === snap.title &&
        prev.lastActivityAt === snap.lastActivityAt &&
        prev.updatedAt === snap.updatedAt &&
        prev.requiresAttention === snap.requiresAttention &&
        prev.attentionReason === snap.attentionReason &&
        prev.backgroundWorkCount === snap.backgroundWorkCount &&
        prev.parentAgentId === snap.parentAgentId &&
        prev.workspaceId === snap.workspaceId &&
        prev.model === snap.model &&
        prev.provider === snap.provider &&
        prev.background === snap.background
      ) {
        return;
      }
      agentsMap.set(id, snap);
      publish();
    },
    upsertWorkspace(id, snap) {
      const prev = workspacesMap.get(id);
      if (snap === null) {
        if (prev) {
          workspacesMap.delete(id);
          publish();
        }
        return;
      }
      if (
        prev &&
        prev.name === snap.name &&
        prev.title === snap.title &&
        prev.branch === snap.branch &&
        prev.indicator === snap.indicator &&
        prev.projectId === snap.projectId &&
        prev.projectDisplayName === snap.projectDisplayName &&
        prev.background === snap.background &&
        prev.diffStat?.additions === snap.diffStat?.additions &&
        prev.diffStat?.deletions === snap.diffStat?.deletions
      ) {
        return;
      }
      workspacesMap.set(id, snap);
      publish();
    },
    upsertProject(id, snap) {
      const prev = projectsMap.get(id);
      if (snap === null) {
        if (prev) {
          projectsMap.delete(id);
          publish();
        }
        return;
      }
      if (prev && prev.displayName === snap.displayName && prev.rootPath === snap.rootPath) {
        return;
      }
      projectsMap.set(id, snap);
      publish();
    },
    prune(agentIds, workspaceIds, projectIds) {
      let changed = false;
      for (const id of Array.from(agentsMap.keys())) {
        if (!agentIds.has(id)) {
          agentsMap.delete(id);
          agentRefsById.delete(id);
          changed = true;
        }
      }
      for (const id of Array.from(workspacesMap.keys())) {
        if (!workspaceIds.has(id)) {
          workspacesMap.delete(id);
          workspaceRefsById.delete(id);
          changed = true;
        }
      }
      for (const id of Array.from(projectsMap.keys())) {
        if (!projectIds.has(id)) {
          projectsMap.delete(id);
          changed = true;
        }
      }
      if (changed) publish();
    },
    setActiveHost(hostId) {
      if (!hostId) {
        if (agentsMap.size === 0 && workspacesMap.size === 0 && projectsMap.size === 0) return;
        agentsMap.clear();
        workspacesMap.clear();
        projectsMap.clear();
        agentRefsById.clear();
        workspaceRefsById.clear();
        publish();
        return;
      }
      // Only remove records belonging to OTHER hosts so transitioning null -> hostId never wipes
      // entities that child observers just wrote for this host (P1-2)!
      let changed = false;
      for (const [id, item] of Array.from(agentsMap.entries())) {
        if (item.hostId !== hostId) {
          agentsMap.delete(id);
          agentRefsById.delete(id);
          changed = true;
        }
      }
      for (const [id, item] of Array.from(workspacesMap.entries())) {
        if (item.hostId !== hostId) {
          workspacesMap.delete(id);
          workspaceRefsById.delete(id);
          changed = true;
        }
      }
      for (const [id, item] of Array.from(projectsMap.entries())) {
        if (item.hostId !== hostId) {
          projectsMap.delete(id);
          changed = true;
        }
      }
      if (changed) publish();
    },
    clear() {
      if (agentsMap.size === 0 && workspacesMap.size === 0 && projectsMap.size === 0) return;
      agentsMap.clear();
      workspacesMap.clear();
      projectsMap.clear();
      agentRefsById.clear();
      workspaceRefsById.clear();
      publish();
    },
  };
}

const AgentEntityObserver = memo(function AgentEntityObserver({
  agentRef,
  bus,
}: {
  agentRef: AgentRef;
  bus: RosterBus;
}) {
  const snap = useAgent(agentRef);
  useEffect(() => {
    bus.setAgentRef(agentRef.id, agentRef);
    if (!snap) {
      bus.upsertAgent(agentRef.id, null);
      return;
    }
    const labelParentId =
      typeof snap.labels?.["paseo.parent-agent-id"] === "string" &&
      snap.labels["paseo.parent-agent-id"].trim().length > 0
        ? snap.labels["paseo.parent-agent-id"].trim()
        : null;
    const resolvedParentAgentId = snap.parentAgentId ?? snap.parentAgent?.id ?? labelParentId;

    bus.upsertAgent(agentRef.id, {
      id: snap.id,
      hostId: snap.hostId,
      workspaceId: snap.workspaceId,
      parentAgentId: resolvedParentAgentId,
      provider: snap.provider,
      model: snap.model,
      status: snap.status,
      background: snap.background,
      backgroundWorkCount: snap.backgroundWork?.count ?? 0,
      title: snap.title,
      cwd: snap.cwd,
      createdAt: snap.createdAt,
      updatedAt: snap.updatedAt,
      lastActivityAt: snap.lastActivityAt,
      requiresAttention: snap.requiresAttention,
      attentionReason: snap.attentionReason,
      currentModeId: snap.currentModeId,
      thinkingOptionId: snap.thinkingOptionId,
    });
  }, [agentRef, bus, snap]);
  return null;
});

const WorkspaceEntityObserver = memo(function WorkspaceEntityObserver({
  workspaceRef,
  bus,
}: {
  workspaceRef: WorkspaceRef;
  bus: RosterBus;
}) {
  const snap = useWorkspace(workspaceRef);
  useEffect(() => {
    bus.setWorkspaceRef(workspaceRef.id, workspaceRef);
    if (!snap) {
      bus.upsertWorkspace(workspaceRef.id, null);
      return;
    }
    bus.upsertWorkspace(workspaceRef.id, {
      id: snap.id,
      hostId: snap.hostId,
      name: snap.name,
      title: snap.title,
      projectId: snap.projectId,
      projectDisplayName: snap.projectDisplayName,
      branch: snap.branch,
      directory: snap.directory,
      kind: snap.kind,
      background: snap.background,
      indicator: snap.indicator,
      diffStat: snap.diffStat,
      pinnedAt: snap.pinnedAt,
      labels: snap.labels,
    });
  }, [workspaceRef, bus, snap]);
  return null;
});

const ProjectEntityObserver = memo(function ProjectEntityObserver({
  projectRef,
  bus,
}: {
  projectRef: ProjectRef;
  bus: RosterBus;
}) {
  const snap = useProject(projectRef);
  useEffect(() => {
    if (!snap) {
      bus.upsertProject(projectRef.id, null);
      return;
    }
    bus.upsertProject(projectRef.id, {
      id: projectRef.id,
      hostId: snap.hostId,
      displayName: snap.displayName,
      rootPath: snap.rootPath,
    });
  }, [projectRef, bus, snap]);
  return null;
});

/**
 * Headless single-host reactive entity collector.
 * Strictly scopes queries to `hosts: [hostId]` and mounts keyed entity observers so
 * entity mutations (status, attentionReason, diffStat, title) trigger immediate re-projection
 * even when the outer *Ref[] array identity stays unchanged.
 */
export function SingleHostRosterCollector({
  hostId,
  bus,
}: {
  hostId: string | null;
  bus: RosterBus;
}) {
  const hostsFilter = useMemo(() => (hostId ? [hostId] : undefined), [hostId]);
  const agentQuery = useMemo(
    () => (hostsFilter ? { hosts: hostsFilter } : { where: () => false }),
    [hostsFilter],
  );
  const workspaceQuery = useMemo(
    () => (hostsFilter ? { hosts: hostsFilter } : { where: () => false }),
    [hostsFilter],
  );
  const projectQuery = useMemo(
    () => (hostsFilter ? { hosts: hostsFilter } : { where: () => false }),
    [hostsFilter],
  );

  const agentRefs = useAgents(agentQuery);
  const workspaceRefs = useWorkspaces(workspaceQuery);
  const projectRefs = useProjects(projectQuery);

  useEffect(() => {
    bus.setActiveHost(hostId);
    if (!hostId) return;
    const agentIds = new Set(agentRefs.map((r) => r.id));
    const workspaceIds = new Set(workspaceRefs.map((r) => r.id));
    const projectIds = new Set(projectRefs.map((r) => r.id));
    bus.prune(agentIds, workspaceIds, projectIds);
  }, [hostId, agentRefs, workspaceRefs, projectRefs, bus]);

  if (!hostId) return null;

  return (
    <>
      {agentRefs.map((ref) => (
        <AgentEntityObserver key={`${hostId}:${ref.key}`} agentRef={ref} bus={bus} />
      ))}
      {workspaceRefs.map((ref) => (
        <WorkspaceEntityObserver key={`${hostId}:${ref.key}`} workspaceRef={ref} bus={bus} />
      ))}
      {projectRefs.map((ref) => (
        <ProjectEntityObserver key={`${hostId}:${ref.key}`} projectRef={ref} bus={bus} />
      ))}
    </>
  );
}

export function useRosterSnapshot(bus: RosterBus): SingleHostRosterSnapshot {
  return useSyncExternalStore(bus.subscribe, bus.getSnapshot, bus.getSnapshot);
}
