import type {
  Adapter,
  AndroidDeviceSnapshot,
  AndroidSelection,
  Artifact,
  Command,
  DetailTabKind,
  DirectoryStateResult,
  Log,
  NavTab,
  RememberedArtifact,
  Run,
  Saved,
  Target,
} from "../shared/contracts";
import type { OutputView } from "./output-state";
import type { ToolList } from "./toolchain-modal";

export type CompactArea = "targets" | "config" | "artifacts";

export type DraftState = {
  options: string;
  artifacts: string;
  initialPresetName: string;
  named: string;
  tool: string | undefined;
  optionsTouched: boolean;
};

export type CachedPlan = { command: Command; fingerprint: string };
export type CachedToolsEntry = { value?: ToolList; error?: string };
export type CachedPreviewEntry = { plan?: CachedPlan; error?: string; field?: "options" | "artifacts" };

export type DiscoveryResult = {
  targets: Target[];
  configurations: Saved[];
  notices: string[];
};

export type CachedRunDetail = {
  detail?: { run: Run; artifacts: Artifact[]; artifactsLimited: boolean };
  rows: Log[];
  trimmed: boolean;
};

export type CachedOutputUi = OutputView & {
  filterText?: string;
  errorsOnly?: boolean;
  visibleLinesLimit?: number;
};

export type WorkbenchSessionSnapshot = {
  discovery?: { result: DiscoveryResult; revision: number };
  saved?: Saved[];
  runs?: Run[];
  rememberedArtifacts?: RememberedArtifact[];
  devices?: AndroidDeviceSnapshot;
  toolsCache: Map<string, CachedToolsEntry>;
  previewCache: Map<string, CachedPreviewEntry>;
  autoVerifiedKeys: Set<string>;
  runDetails: Map<string, CachedRunDetail>;
  outputViews: Map<string, CachedOutputUi>;
  selection?: string;
  androidSel?: AndroidSelection;
  draft?: DraftState;
  nav?: NavTab;
  compactArea?: CompactArea;
  runId?: string;
  detailTab?: DetailTabKind;
  dockHeight?: number;
  sidebarWidth?: number;
  expandedArtifacts?: boolean;
  targetSearch?: string;
  targetAdapterFilter?: Adapter | "all";
  onlyNew?: boolean;
};

export type ScreenHostCache = {
  lastDirectory?: string;
  dirState?: DirectoryStateResult;
};

const MAX_WORKBENCH_SESSIONS = 16;
const MAX_RUN_DETAILS_PER_SCOPE = 8;

const workbenchSessions = new Map<string, WorkbenchSessionSnapshot>();
const screenHostCaches = new Map<string, ScreenHostCache>();

function touchSession(scopeKey: string, session: WorkbenchSessionSnapshot) {
  workbenchSessions.delete(scopeKey);
  workbenchSessions.set(scopeKey, session);
  while (workbenchSessions.size > MAX_WORKBENCH_SESSIONS) {
    const oldest = workbenchSessions.keys().next();
    if (oldest.done) break;
    workbenchSessions.delete(oldest.value);
  }
}

export function getWorkbenchSession(scopeKey: string): WorkbenchSessionSnapshot | undefined {
  const existing = workbenchSessions.get(scopeKey);
  if (existing) touchSession(scopeKey, existing);
  return existing;
}

export function ensureWorkbenchSession(scopeKey: string): WorkbenchSessionSnapshot {
  const existing = workbenchSessions.get(scopeKey);
  if (existing) {
    touchSession(scopeKey, existing);
    return existing;
  }
  const created: WorkbenchSessionSnapshot = {
    toolsCache: new Map(),
    previewCache: new Map(),
    autoVerifiedKeys: new Set(),
    runDetails: new Map(),
    outputViews: new Map(),
  };
  touchSession(scopeKey, created);
  return created;
}

export function updateWorkbenchSession(scopeKey: string, patch: Partial<WorkbenchSessionSnapshot>): void {
  const session = ensureWorkbenchSession(scopeKey);
  Object.assign(session, patch);
}

export function setCachedRunDetail(scopeKey: string, runId: string, entry: CachedRunDetail): void {
  const session = ensureWorkbenchSession(scopeKey);
  session.runDetails.delete(runId);
  session.runDetails.set(runId, entry);
  while (session.runDetails.size > MAX_RUN_DETAILS_PER_SCOPE) {
    const oldest = session.runDetails.keys().next();
    if (oldest.done) break;
    session.runDetails.delete(oldest.value);
  }
}

export function getScreenHostCache(hostId: string): ScreenHostCache | undefined {
  return screenHostCaches.get(hostId);
}

export function updateScreenHostCache(hostId: string, patch: Partial<ScreenHostCache>): void {
  const prev = screenHostCaches.get(hostId) ?? {};
  screenHostCaches.set(hostId, { ...prev, ...patch });
}

export function clearWorkbenchSessions(): void {
  workbenchSessions.clear();
  screenHostCaches.clear();
}
