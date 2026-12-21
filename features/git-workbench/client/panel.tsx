import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  useActionHandler,
  useActionScope,
  useRpc,
  useSubscription,
  useWorkspace,
  useWorkspaceLayout,
  type PluginSubscriptionState,
  type PluginTab,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { Icon, Loading, useToast } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import * as rpc from "../shared/contracts";
import type {
  BranchInfo,
  BranchList,
  CommitDetailResult,
  CommitItem,
  CompareResult,
  DiffResult,
  GitConsoleEntry,
  GitTargetScope,
  OperationState,
  RepoStatus,
  RepoWatchEvent,
  StashDetailResult,
  StashItem,
} from "../shared/contracts";
import { BranchesPane } from "./branches-pane.tsx";
import { ChangesPane, type CommitSubmitInput, type DiscardTargetItem, type SelectedChange } from "./changes-pane.tsx";
import { CommitGraphDock, type DockTab, type LogFilters } from "./commit-graph.tsx";
import { CommitInspector, CompareInspector, StashInspector } from "./commit-inspector.tsx";
import { DiffViewer, type DiffViewMode } from "./diff-viewer.tsx";
import { GitModals, type ModalState } from "./modals.tsx";
import { StashesPane } from "./stashes-pane.tsx";
import { Badge, Button, Caption, Chip, Notice, PaneHead, ResizeHandle, Tab, Tabs, VerticalResizeHandle, clampNumber, errorMessage, uiStyles } from "./ui.tsx";

export const gitPanelParams = z.object({
  tab: z.enum(["changes", "branches", "stashes"]).optional(),
  commitHash: z.string().optional(),
});
export type GitPanelParams = z.infer<typeof gitPanelParams>;

type SideTab = "changes" | "branches" | "stashes";
type CompactArea = "changes" | "diff" | "branches" | "stashes" | "graph";
type MainMode =
  | { kind: "working"; selection?: SelectedChange }
  | { kind: "commit"; hash: string; path?: string }
  | { kind: "compare"; baseRef: string; targetRef: string; path?: string }
  | { kind: "stash"; ref: string; path?: string };

interface PersistedState {
  dockHeight?: number;
  dockCollapsed?: boolean;
  sidebarWidth?: number;
  inspectorFilesWidth?: number;
  diffViewMode?: DiffViewMode;
  ignoreWhitespace?: boolean;
  allBranches?: boolean;
}

function readPersistedState(raw: unknown): PersistedState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  return {
    dockHeight: typeof obj.dockHeight === "number" && Number.isFinite(obj.dockHeight) ? obj.dockHeight : undefined,
    dockCollapsed: typeof obj.dockCollapsed === "boolean" ? obj.dockCollapsed : undefined,
    sidebarWidth: typeof obj.sidebarWidth === "number" && Number.isFinite(obj.sidebarWidth) ? obj.sidebarWidth : undefined,
    inspectorFilesWidth:
      typeof obj.inspectorFilesWidth === "number" && Number.isFinite(obj.inspectorFilesWidth)
        ? obj.inspectorFilesWidth
        : undefined,
    diffViewMode: obj.diffViewMode === "split" || obj.diffViewMode === "unified" ? obj.diffViewMode : undefined,
    ignoreWhitespace: typeof obj.ignoreWhitespace === "boolean" ? obj.ignoreWhitespace : undefined,
    allBranches: typeof obj.allBranches === "boolean" ? obj.allBranches : undefined,
  };
}

type RefreshScope = "all" | "status" | "status-and-stash" | "console";

const WORKING_TREE_WATCH_REASONS = new Set([
  "fs-worktree",
  "stage",
  "unstage",
  "discard",
  "hunk-stage",
  "hunk-unstage",
  "hunk-revert",
  "hunk-revert-staged",
  "resolve",
]);

function RepoWatcher({
  targetScope,
  onChanged,
  onStateChange,
}: {
  targetScope: GitTargetScope;
  onChanged(event: RepoWatchEvent): void;
  onStateChange(state: PluginSubscriptionState): void;
}) {
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const state = useSubscription(rpc.watchRepoSub, targetScope, (event) => {
    onChangedRef.current(event);
  });
  useEffect(() => {
    onStateChange(state);
  }, [state, onStateChange]);
  return null;
}

export interface GitWorkbenchProps {
  targetScope: GitTargetScope;
  scopeKey: string;
  params?: GitPanelParams;
  revision?: number;
  layout: PluginWorkspacePanelProps["layout"];
  theme: PluginWorkspacePanelProps["theme"];
  tab?: PluginTab;
  onOpenFile?: (path: string) => void;
  toolbarPrefix?: ReactNode;
  directoryLabel?: string;
}

export function GitPanel(props: PluginWorkspacePanelProps<GitPanelParams>) {
  const toast = useToast();
  const workspaceLayout = useWorkspaceLayout(props.workspaceId);
  // Paseo 0.22.1 plugin workers do not opt into `projectless_workspaces`, so daemon `workspaces.ref`
  // returns null for managed no-project workspaces; forward the client-known directory only for active
  // projectless workspaces so the server can fall back safely without bypassing archived workspaces.
  const fallbackDirectory =
    useWorkspace(
      props.workspaceId,
      (ws) => ((ws.project === null || ws.projectId === null) && !ws.archivingAt && ws.directory.trim().length > 0 ? ws.directory : undefined),
    ) ?? undefined;
  const targetScope = useMemo<GitTargetScope>(
    () => (fallbackDirectory ? { workspaceId: props.workspaceId, directory: fallbackDirectory } : { workspaceId: props.workspaceId }),
    [props.workspaceId, fallbackDirectory],
  );
  const scopeKey = JSON.stringify([props.host.id, "ws", props.workspaceId]);
  // Include fallbackDirectory in the remount key so archiving/hydration transitions cleanly reset
  // debounced watch timers, subscriptions, and stale repo snapshots.
  const mountKey = JSON.stringify([props.host.id, "ws", props.workspaceId, fallbackDirectory ?? ""]);
  const openFileInPaseo = useCallback(
    (path: string) => {
      try {
        workspaceLayout.open({ panelId: "paseo/file", params: { path } }, { intent: "reveal" });
      } catch (err) {
        toast.error(`无法打开文件：${errorMessage(err)}`);
      }
    },
    [workspaceLayout, toast],
  );
  return (
    <GitWorkbench
      key={mountKey}
      targetScope={targetScope}
      scopeKey={scopeKey}
      params={props.params}
      revision={props.revision}
      layout={props.layout}
      theme={props.theme}
      tab={props.tab}
      onOpenFile={openFileInPaseo}
    />
  );
}

export function GitWorkbench({
  targetScope,
  scopeKey,
  params,
  revision = 0,
  layout,
  theme: { colors },
  tab,
  onOpenFile,
  toolbarPrefix,
  directoryLabel,
}: GitWorkbenchProps) {
  const toast = useToast();
  const initial = useRef<PersistedState>(readPersistedState(tab?.state)).current;
  const tabRef = useRef(tab);
  tabRef.current = tab;

  // RPC bindings
  const getStatus = useRpc(rpc.statusRpc);
  const getBranches = useRpc(rpc.branchesRpc);
  const getLog = useRpc(rpc.logRpc);
  const getDiff = useRpc(rpc.diffRpc);
  const getCommitDetail = useRpc(rpc.commitDetailRpc);
  const getCompare = useRpc(rpc.compareRpc);
  const getStashes = useRpc(rpc.stashesRpc);
  const getStashDetail = useRpc(rpc.stashDetailRpc);
  const getConsoleLog = useRpc(rpc.consoleLogRpc);
  const clearConsoleLog = useRpc(rpc.consoleClearRpc);

  const runInitRepo = useRpc(rpc.initRepoRpc);
  const runStage = useRpc(rpc.stageRpc);
  const runUnstage = useRpc(rpc.unstageRpc);
  const runDiscard = useRpc(rpc.discardRpc);
  const runApplyHunk = useRpc(rpc.applyHunkRpc);
  const runResolveConflict = useRpc(rpc.resolveConflictRpc);
  const runCommit = useRpc(rpc.commitRpc);
  const runFetch = useRpc(rpc.fetchRpc);
  const runPull = useRpc(rpc.pullRpc);
  const runPush = useRpc(rpc.pushRpc);
  const runCheckout = useRpc(rpc.checkoutRpc);
  const runCreateBranch = useRpc(rpc.createBranchRpc);
  const runDeleteBranch = useRpc(rpc.deleteBranchRpc);
  const runRenameBranch = useRpc(rpc.renameBranchRpc);
  const runMerge = useRpc(rpc.mergeRpc);
  const runRebase = useRpc(rpc.rebaseRpc);
  const runCherryPick = useRpc(rpc.cherryPickRpc);
  const runRevertCommit = useRpc(rpc.revertCommitRpc);
  const runReset = useRpc(rpc.resetRpc);
  const runStashSave = useRpc(rpc.stashSaveRpc);
  const runStashAction = useRpc(rpc.stashActionRpc);

  // Core data state
  const [status, setStatus] = useState<RepoStatus>();
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState("");
  const [branches, setBranches] = useState<BranchList>();
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [stashes, setStashes] = useState<StashItem[]>([]);
  const [stashesLoading, setStashesLoading] = useState(false);
  const [commits, setCommits] = useState<CommitItem[]>([]);
  const [hasMoreCommits, setHasMoreCommits] = useState(false);
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState("");
  const [consoleEntries, setConsoleEntries] = useState<GitConsoleEntry[]>([]);
  const [watchState, setWatchState] = useState<PluginSubscriptionState>({ status: "connecting" });

  // UI navigation & view state
  const [sideTab, setSideTab] = useState<SideTab>(params?.tab ?? "changes");
  const [compactArea, setCompactArea] = useState<CompactArea>("changes");
  const [dockTab, setDockTab] = useState<DockTab>("graph");
  const [mainMode, setMainMode] = useState<MainMode>(
    params?.commitHash ? { kind: "commit", hash: params.commitHash } : { kind: "working" },
  );
  const [diffViewMode, setDiffViewMode] = useState<DiffViewMode>(initial.diffViewMode ?? "split");
  const [ignoreWhitespace, setIgnoreWhitespace] = useState<boolean>(initial.ignoreWhitespace ?? false);
  const [logFilters, setLogFilters] = useState<LogFilters>({
    branch: initial.allBranches === false ? "HEAD" : "",
    search: "",
    author: "",
    path: "",
    commit: "",
    firstParent: false,
  });
  const [dockHeight, setDockHeight] = useState<number | undefined>(initial.dockHeight);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(initial.dockCollapsed ?? false);
  const [sidebarWidth, setSidebarWidth] = useState<number | undefined>(initial.sidebarWidth);
  const [inspectorFilesWidth, setInspectorFilesWidth] = useState<number>(initial.inspectorFilesWidth ?? 236);
  const [modal, setModal] = useState<ModalState>({ kind: "none" });
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [skipHooks, setSkipHooks] = useState(false);
  const toggleSkipHooks = useCallback(() => setSkipHooks((v) => !v), []);

  // Main inspector payloads
  const [workingDiff, setWorkingDiff] = useState<DiffResult>();
  const [workingDiffLoading, setWorkingDiffLoading] = useState(false);
  const [workingDiffError, setWorkingDiffError] = useState("");

  const [commitDetail, setCommitDetail] = useState<CommitDetailResult>();
  const [commitDetailLoading, setCommitDetailLoading] = useState(false);
  const [commitDetailError, setCommitDetailError] = useState("");

  const [compareDetail, setCompareDetail] = useState<CompareResult>();
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState("");

  const [stashDetail, setStashDetail] = useState<StashDetailResult>();
  const [stashDetailLoading, setStashDetailLoading] = useState(false);
  const [stashDetailError, setStashDetailError] = useState("");

  // Layout measurement
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const compact = layout.compact || (width > 0 && width <= 860);
  const tight = width > 0 && width <= 540;
  const minSidebar = 210;
  const maxSidebar = width > 0 ? Math.max(minSidebar, Math.min(560, Math.floor(width * 0.52))) : 520;
  const defaultNavWidth = width > 0 ? clampNumber(Math.round(width * 0.28), 270, 360) : 300;
  const navWidth = compact ? width : clampNumber(sidebarWidth ?? defaultNavWidth, minSidebar, maxSidebar);
  const mainWidth = Math.max(0, width - (compact ? 0 : navWidth + 7));
  const narrowMain = mainWidth > 0 && mainWidth < 560;
  const maxInspectorFilesWidth = mainWidth > 0 ? Math.max(160, Math.min(480, Math.floor(mainWidth * 0.55))) : 420;
  const upperAndDock = Math.max(0, height - 46 - (compact ? 36 : 0));
  const minDock = Math.min(120, Math.floor(upperAndDock * 0.4));
  const maxDock = Math.max(minDock, Math.min(Math.floor(upperAndDock * 0.65), upperAndDock - 180));
  const effectiveDock = clampNumber(
    dockHeight ?? (height <= 560 ? 150 : clampNumber(Math.round(height * 0.30), 170, 280)),
    minDock,
    maxDock,
  );

  // Direct DOM refs for zero-rerender 60/120fps splitter dragging on web
  const sidebarPaneRef = useRef<View | null>(null);
  const dockPaneRef = useRef<View | null>(null);

  // Persist tab UI preferences (debounced so rapid resizes never spam the host layout store)
  const lastSaved = useRef(JSON.stringify(initial));
  const allBranchesPref = logFilters.branch === "";
  useEffect(() => {
    const next = {
      dockHeight: dockHeight ?? null,
      dockCollapsed,
      sidebarWidth: sidebarWidth ?? null,
      inspectorFilesWidth,
      diffViewMode,
      ignoreWhitespace,
      allBranches: allBranchesPref,
    };
    const serialized = JSON.stringify(next);
    if (serialized === lastSaved.current) return;
    const timer = setTimeout(() => {
      if (serialized === lastSaved.current) return;
      lastSaved.current = serialized;
      try {
        tabRef.current?.setState(next);
      } catch {}
    }, 320);
    return () => clearTimeout(timer);
  }, [dockHeight, dockCollapsed, sidebarWidth, inspectorFilesWidth, diffViewMode, ignoreWhitespace, allBranchesPref]);

  // React to params retargeting
  useEffect(() => {
    if (params?.tab) setSideTab(params.tab);
    if (params?.commitHash) {
      setMainMode({ kind: "commit", hash: params.commitHash });
      if (compact) setCompactArea("diff");
    }
  }, [params?.tab, params?.commitHash, revision, compact]);

  // Dynamic tab title with branch & change count
  const totalChanges = useMemo(() => {
    if (!status?.isGitRepo) return 0;
    return status.conflicted.length + status.staged.length + status.unstaged.length + status.untracked.length;
  }, [status]);

  const setTabTitle = tab?.setTitle;
  useEffect(() => {
    if (!setTabTitle) return;
    if (!status?.isGitRepo) {
      setTabTitle(null);
      return;
    }
    const label = status.detached
      ? `HEAD@${status.headOid?.slice(0, 7) ?? ""}`
      : status.branch ?? "Git";
    setTabTitle(totalChanges > 0 ? `Git · ${label} (${totalChanges})` : `Git · ${label}`);
  }, [setTabTitle, status?.isGitRepo, status?.branch, status?.detached, status?.headOid, totalChanges]);

  // Refs to keep data loaders stable and avoid cascading re-runs on filter/mode changes
  const logFiltersRef = useRef(logFilters);
  logFiltersRef.current = logFilters;
  const mainModeRef = useRef(mainMode);
  mainModeRef.current = mainMode;
  const isGitRepoRef = useRef(false);
  isGitRepoRef.current = Boolean(status?.isGitRepo);
  const logReqSeqRef = useRef(0);
  const statusReqSeqRef = useRef(0);
  const suppressWatchUntilRef = useRef(0);
  const watchDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (watchDebounceRef.current) {
        clearTimeout(watchDebounceRef.current);
        watchDebounceRef.current = undefined;
      }
      statusReqSeqRef.current++;
      logReqSeqRef.current++;
    };
  }, [targetScope]);

  // Core data loaders
  const loadConsole = useCallback(async () => {
    try {
      const res = await getConsoleLog(targetScope);
      setConsoleEntries(res.entries);
    } catch {}
  }, [getConsoleLog, targetScope]);

  const loadBranches = useCallback(async () => {
    setBranchesLoading(true);
    try {
      const res = await getBranches(targetScope);
      setBranches(res);
    } catch {
      // Non-fatal background fetch
    } finally {
      setBranchesLoading(false);
    }
  }, [getBranches, targetScope]);

  const loadStashes = useCallback(async () => {
    setStashesLoading(true);
    try {
      const res = await getStashes(targetScope);
      setStashes(res.stashes);
    } catch {
      // Non-fatal background fetch
    } finally {
      setStashesLoading(false);
    }
  }, [getStashes, targetScope]);

  const loadLog = useCallback(
    async (opts: { append?: boolean; skip?: number; filters?: LogFilters } = {}) => {
      const seq = ++logReqSeqRef.current;
      const activeFilters = opts.filters ?? logFiltersRef.current;
      setLogLoading(true);
      setLogError("");
      try {
        const trimmedBranch = activeFilters.branch.trim();
        const res = await getLog({
          ...targetScope,
          all: trimmedBranch === "",
          ref: trimmedBranch && trimmedBranch !== "HEAD" ? trimmedBranch : undefined,
          firstParent: activeFilters.firstParent,
          search: activeFilters.search.trim() || undefined,
          author: activeFilters.author.trim() || undefined,
          path: activeFilters.path.trim() || undefined,
          commit: activeFilters.commit.trim() || undefined,
          limit: 60,
          skip: opts.skip ?? 0,
        });
        if (seq !== logReqSeqRef.current) return;
        setCommits((prev) => (opts.append ? [...prev, ...res.commits] : res.commits));
        setHasMoreCommits(res.hasMore);
      } catch (err) {
        if (seq !== logReqSeqRef.current) return;
        setLogError(errorMessage(err));
      } finally {
        if (seq === logReqSeqRef.current) {
          setLogLoading(false);
        }
      }
    },
    [getLog, targetScope],
  );

  const refreshStatus = useCallback(
    async (silent = false): Promise<RepoStatus | undefined> => {
      const seq = ++statusReqSeqRef.current;
      if (!silent) setStatusLoading(true);
      setStatusError("");
      try {
        const st = await getStatus(targetScope);
        if (seq !== statusReqSeqRef.current) return undefined;
        setStatus(st);
        if (!st.isGitRepo) {
          setBranches(undefined);
          setStashes([]);
          setCommits([]);
          setHasMoreCommits(false);
        }
        return st;
      } catch (err) {
        if (seq === statusReqSeqRef.current) {
          setStatusError(errorMessage(err));
        }
        return undefined;
      } finally {
        if (seq === statusReqSeqRef.current) {
          setStatusLoading(false);
        }
      }
    },
    [getStatus, targetScope],
  );

  const refreshAll = useCallback(
    async (silent = false) => {
      // Once known to be a Git repo, fire status + log + branches + stashes in parallel so
      // panel interaction is never blocked behind a sequential waterfall.
      if (isGitRepoRef.current) {
        void loadLog({ append: false, skip: 0 });
        void loadBranches();
        void loadStashes();
        void loadConsole();
        await refreshStatus(silent);
        return;
      }

      // First open: resolve status first to detect non-git dirs cleanly, then immediately paint
      // Changes/Diff without waiting for background log/branches/stashes fetches.
      const st = await refreshStatus(silent);
      if (!st?.isGitRepo) return;
      void loadLog({ append: false, skip: 0 });
      void loadBranches();
      void loadStashes();
      void loadConsole();
    },
    [refreshStatus, loadLog, loadBranches, loadStashes, loadConsole],
  );

  // Initial load on workspace mount ONLY (decoupled from logFilters)
  useEffect(() => {
    void refreshAll(false);
  }, [refreshAll]);

  // Reload log ONLY when filters change (debounced for text inputs, never triggers status/branches)
  const logFilterReady = useRef(false);
  useEffect(() => {
    if (!logFilterReady.current) {
      logFilterReady.current = true;
      return;
    }
    if (!isGitRepoRef.current) return;
    const hasText = Boolean(logFilters.search || logFilters.author || logFilters.path || logFilters.commit);
    const timer = setTimeout(() => {
      void loadLog({ append: false, skip: 0, filters: logFilters });
    }, hasText ? 260 : 0);
    return () => clearTimeout(timer);
  }, [logFilters, loadLog]);

  // Action scope + refresh shortcut
  const scope = useActionScope("git-workbench");
  useActionHandler(
    "git-workbench-refresh",
    () => {
      void refreshAll(false);
    },
    { scope },
  );

  // Auto-select first changed file when in working mode and current selection disappeared
  useEffect(() => {
    if (!status?.isGitRepo || mainMode.kind !== "working") return;
    const currentSel = mainMode.selection;
    const exists = (sel?: SelectedChange): boolean => {
      if (!sel) return false;
      const list =
        sel.scope === "conflicted"
          ? status.conflicted
          : sel.scope === "staged"
            ? status.staged
            : sel.scope === "unstaged"
              ? status.unstaged
              : status.untracked;
      return list.some((f) => f.path === sel.path);
    };
    if (exists(currentSel)) return;
    const next: SelectedChange | undefined = status.conflicted[0]
      ? { scope: "conflicted", path: status.conflicted[0].path }
      : status.unstaged[0]
        ? { scope: "unstaged", path: status.unstaged[0].path }
        : status.staged[0]
          ? { scope: "staged", path: status.staged[0].path }
          : status.untracked[0]
            ? { scope: "untracked", path: status.untracked[0].path }
            : undefined;
    if (next?.path !== currentSel?.path || next?.scope !== currentSel?.scope) {
      setMainMode({ kind: "working", selection: next });
    }
  }, [status, mainMode]);

  // Load main diff / commit / compare / stash detail
  const [detailTick, bumpDetailTick] = useState(0);

  useEffect(() => {
    if (!status?.isGitRepo) return;
    let cancelled = false;

    if (mainMode.kind === "working") {
      if (!mainMode.selection) {
        setWorkingDiff(undefined);
        setWorkingDiffError("");
        setWorkingDiffLoading(false);
        return;
      }
      setWorkingDiffLoading(true);
      setWorkingDiffError("");
      void getDiff({
        ...targetScope,
        scope: mainMode.selection.scope,
        path: mainMode.selection.path,
        ignoreWhitespace,
      }).then(
        (res) => { if (!cancelled) setWorkingDiff(res); },
        (err) => { if (!cancelled) setWorkingDiffError(errorMessage(err)); },
      ).finally(() => { if (!cancelled) setWorkingDiffLoading(false); });
    } else if (mainMode.kind === "commit") {
      setCommitDetailLoading(true);
      setCommitDetailError("");
      void getCommitDetail({
        ...targetScope,
        hash: mainMode.hash,
        path: mainMode.path,
        ignoreWhitespace,
      }).then(
        (res) => { if (!cancelled) setCommitDetail(res); },
        (err) => { if (!cancelled) setCommitDetailError(errorMessage(err)); },
      ).finally(() => { if (!cancelled) setCommitDetailLoading(false); });
    } else if (mainMode.kind === "compare") {
      setCompareLoading(true);
      setCompareError("");
      void getCompare({
        ...targetScope,
        baseRef: mainMode.baseRef,
        targetRef: mainMode.targetRef,
        path: mainMode.path,
        ignoreWhitespace,
      }).then(
        (res) => { if (!cancelled) setCompareDetail(res); },
        (err) => { if (!cancelled) setCompareError(errorMessage(err)); },
      ).finally(() => { if (!cancelled) setCompareLoading(false); });
    } else if (mainMode.kind === "stash") {
      setStashDetailLoading(true);
      setStashDetailError("");
      void getStashDetail({
        ...targetScope,
        ref: mainMode.ref,
        path: mainMode.path,
        ignoreWhitespace,
      }).then(
        (res) => { if (!cancelled) setStashDetail(res); },
        (err) => { if (!cancelled) setStashDetailError(errorMessage(err)); },
      ).finally(() => { if (!cancelled) setStashDetailLoading(false); });
    }

    return () => { cancelled = true; };
  }, [
    status?.isGitRepo,
    mainMode,
    ignoreWhitespace,
    detailTick,
    targetScope,
    getDiff,
    getCommitDetail,
    getCompare,
    getStashDetail,
  ]);

  // Real-time repo change callback — scoped & coalesced so mutations never trigger duplicate storms
  const handleRepoChanged = useCallback(
    (event: RepoWatchEvent) => {
      if (event.reason === "console") {
        void loadConsole();
        return;
      }
      if (Date.now() < suppressWatchUntilRef.current) {
        return;
      }
      if (watchDebounceRef.current) clearTimeout(watchDebounceRef.current);
      const workingOnly = WORKING_TREE_WATCH_REASONS.has(event.reason);
      watchDebounceRef.current = setTimeout(() => {
        watchDebounceRef.current = undefined;
        if (workingOnly && isGitRepoRef.current) {
          void refreshStatus(true);
          if (mainModeRef.current.kind === "working") {
            bumpDetailTick((n) => n + 1);
          }
          return;
        }
        void refreshAll(true);
        if (mainModeRef.current.kind === "working" || mainModeRef.current.kind === "stash") {
          bumpDetailTick((n) => n + 1);
        }
      }, 220);
    },
    [loadConsole, refreshStatus, refreshAll],
  );

  // Mutation helper with scoped refresh & watch suppression
  const runMutation = useCallback(
    async (
      task: () => Promise<{ message: string; conflicted?: boolean } | void>,
      opts: { closeModal?: boolean; scope?: RefreshScope } = {},
    ): Promise<boolean> => {
      if (busy) return false;
      const scope = opts.scope ?? "all";
      setBusy(true);
      setActionError("");
      // Suppress redundant self-triggered watchRepo events while mutation runs & settles
      suppressWatchUntilRef.current = Date.now() + 30_000;
      try {
        const res = await task();
        if (opts.closeModal) setModal({ kind: "none" });
        if (res?.message) {
          toast.show(res.message, { variant: res.conflicted ? "warning" : "success" });
        }
        suppressWatchUntilRef.current = Date.now() + 1200;

        if (scope === "console") {
          await loadConsole();
        } else if (scope === "status") {
          await refreshStatus(true);
          if (mainModeRef.current.kind === "working") {
            bumpDetailTick((n) => n + 1);
          }
          void loadConsole();
        } else if (scope === "status-and-stash") {
          await refreshStatus(true);
          void loadStashes();
          void loadConsole();
          if (mainModeRef.current.kind === "working" || mainModeRef.current.kind === "stash") {
            bumpDetailTick((n) => n + 1);
          }
        } else {
          await refreshAll(true);
          if (mainModeRef.current.kind === "working" || mainModeRef.current.kind === "compare") {
            bumpDetailTick((n) => n + 1);
          }
        }
        return true;
      } catch (err) {
        suppressWatchUntilRef.current = Date.now() + 600;
        const msg = errorMessage(err);
        setActionError(msg);
        toast.error(msg);
        void loadConsole();
        return false;
      } finally {
        setBusy(false);
      }
    },
    [busy, toast, refreshAll, refreshStatus, loadStashes, loadConsole],
  );

  const filterLogByFile = useCallback(
    (path: string) => {
      setLogFilters((prev) => ({ ...prev, path }));
      setDockTab("graph");
      setDockCollapsed(false);
      if (compact) setCompactArea("graph");
    },
    [compact],
  );

  // Handlers
  const handleSelectChange = useCallback(
    (sel: SelectedChange) => {
      setMainMode({ kind: "working", selection: sel });
      if (compact) setCompactArea("diff");
    },
    [compact],
  );

  const handleSelectCommit = useCallback(
    (commit: CommitItem) => {
      setMainMode({ kind: "commit", hash: commit.hash });
      if (compact) setCompactArea("diff");
    },
    [compact],
  );

  const handleSelectStash = useCallback(
    (stash: StashItem) => {
      setMainMode({ kind: "stash", ref: stash.ref });
      if (compact) setCompactArea("diff");
    },
    [compact],
  );

  const handleCheckoutBranch = useCallback(
    (branch: BranchInfo) => {
      const noVerify = skipHooks || undefined;
      void runMutation(
        async () => {
          if (branch.kind === "remote") {
            const slash = branch.name.indexOf("/");
            const localName = slash > 0 ? branch.name.slice(slash + 1) : branch.name;
            const alreadyExists = branches?.local.some((b) => b.name === localName);
            if (alreadyExists) {
              return runCheckout({ ...targetScope, ref: localName, noVerify });
            }
            return runCheckout({ ...targetScope, ref: branch.name, createBranch: localName, trackRemote: true, noVerify });
          }
          return runCheckout({ ...targetScope, ref: branch.name, noVerify });
        },
        { closeModal: true, scope: "all" },
      );
    },
    [runMutation, branches?.local, runCheckout, targetScope, skipHooks],
  );

  const handleOperationAction = useCallback(
    (op: Exclude<OperationState, "none">, action: "continue" | "abort" | "skip") => {
      const noVerify = skipHooks || undefined;
      void runMutation(
        async () => {
          if (op === "merging") return runMerge({ ...targetScope, action: action === "skip" ? "abort" : action, noVerify });
          if (op === "rebasing") return runRebase({ ...targetScope, action, noVerify });
          if (op === "cherry-picking") return runCherryPick({ ...targetScope, action: action === "skip" ? "abort" : action, noVerify });
          return runRevertCommit({ ...targetScope, action: action === "skip" ? "abort" : action, noVerify });
        },
        { scope: "all" },
      );
    },
    [runMutation, runMerge, runRebase, runCherryPick, runRevertCommit, targetScope, skipHooks],
  );

  const handleCommit = useCallback(
    async (input: CommitSubmitInput): Promise<boolean> => {
      return runMutation(
        async () => {
          const res = await runCommit({
            ...targetScope,
            message: input.message,
            amend: input.amend,
            stageAll: input.stageAll,
            push: input.push,
            noVerify: input.noVerify || undefined,
          });
          if (input.push && res.pushed === false) {
            return { message: `${res.message}：${res.pushMessage ?? ""}`, conflicted: true };
          }
          return { message: res.message };
        },
        { scope: "all" },
      );
    },
    [runMutation, runCommit, targetScope],
  );

  const currentWorkingSel = mainMode.kind === "working" ? mainMode.selection : undefined;
  const activeCommitHash = mainMode.kind === "commit" ? mainMode.hash : undefined;
  const activeStashRef = mainMode.kind === "stash" ? mainMode.ref : undefined;

  const handleToggleIgnoreWhitespace = useCallback(() => setIgnoreWhitespace((v) => !v), []);
  const handleStagePaths = useCallback(
    (paths: string[]) => void runMutation(() => runStage({ ...targetScope, paths }), { scope: "status" }),
    [runMutation, runStage, targetScope],
  );
  const handleStageAll = useCallback(
    () => void runMutation(() => runStage({ ...targetScope, paths: "all" }), { scope: "status" }),
    [runMutation, runStage, targetScope],
  );
  const handleUnstagePaths = useCallback(
    (paths: string[]) => void runMutation(() => runUnstage({ ...targetScope, paths }), { scope: "status" }),
    [runMutation, runUnstage, targetScope],
  );
  const handleUnstageAll = useCallback(
    () => void runMutation(() => runUnstage({ ...targetScope, paths: "all" }), { scope: "status" }),
    [runMutation, runUnstage, targetScope],
  );
  const handleOpenDiscardModal = useCallback((items: DiscardTargetItem[]) => setModal({ kind: "discard", items }), []);
  const handleResolveConflict = useCallback(
    (path: string, strategy: "ours" | "theirs" | "mark-resolved") =>
      void runMutation(() => runResolveConflict({ ...targetScope, path, strategy }), { scope: "status" }),
    [runMutation, runResolveConflict, targetScope],
  );
  const handleOpenStashModal = useCallback(() => setModal({ kind: "stash-save" }), []);
  const handleCloseModal = useCallback(() => setModal({ kind: "none" }), []);
  const handleToggleDockCollapse = useCallback(() => setDockCollapsed((c) => !c), []);
  const handleChangeLogFilters = useCallback(
    (patch: Partial<LogFilters>) => setLogFilters((prev) => ({ ...prev, ...patch })),
    [],
  );
  const handleResetLogFilters = useCallback(
    () => setLogFilters({ branch: "", search: "", author: "", path: "", commit: "", firstParent: false }),
    [],
  );
  const commitsCountRef = useRef(0);
  commitsCountRef.current = commits.length;
  const handleLoadMoreCommits = useCallback(
    () => void loadLog({ append: true, skip: commitsCountRef.current }),
    [loadLog],
  );
  const handleRefreshLog = useCallback(() => void loadLog({ append: false, skip: 0 }), [loadLog]);
  const handleClearConsole = useCallback(
    () => void runMutation(() => clearConsoleLog(targetScope), { scope: "console" }),
    [runMutation, clearConsoleLog, targetScope],
  );
  const handleRefreshConsole = useCallback(() => void loadConsole(), [loadConsole]);
  const handleApplyHunk = useCallback(
    (patch: string, mode: "stage" | "unstage" | "revert" | "revert-staged") =>
      void runMutation(() => runApplyHunk({ ...targetScope, patch, mode }), { scope: "status" }),
    [runMutation, runApplyHunk, targetScope],
  );

  const selPath = currentWorkingSel?.path;
  const selScope = currentWorkingSel?.scope;
  const handleStageCurrentFile = useMemo(
    () => (selPath ? () => handleStagePaths([selPath]) : undefined),
    [selPath, handleStagePaths],
  );
  const handleUnstageCurrentFile = useMemo(
    () => (selPath ? () => handleUnstagePaths([selPath]) : undefined),
    [selPath, handleUnstagePaths],
  );
  const handleDiscardCurrentFile = useMemo(
    () =>
      selPath && selScope
        ? () => handleOpenDiscardModal([{ path: selPath, untracked: selScope === "untracked" }])
        : undefined,
    [selPath, selScope, handleOpenDiscardModal],
  );
  const handleResolveCurrentConflict = useMemo(
    () =>
      selPath && selScope === "conflicted"
        ? (strategy: "ours" | "theirs" | "mark-resolved") => handleResolveConflict(selPath, strategy)
        : undefined,
    [selPath, selScope, handleResolveConflict],
  );

  // Non-Git repository state
  if (!statusLoading && status && !status.isGitRepo) {
    return (
      <View style={[local.root, { backgroundColor: colors.surface0 }]}>
        {toolbarPrefix ? (
          <View style={[local.toolbar, tight && local.toolbarTight, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
            <View style={[uiStyles.inline, local.leftCluster]}>
              {toolbarPrefix}
            </View>
          </View>
        ) : null}
        <View style={[local.root, local.nonGit]}>
          <View style={[local.nonGitCard, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
            <Icon name="GitBranch" size={32} color={colors.accent} />
            <Text style={[uiStyles.label, { fontSize: 16, fontWeight: "700", color: colors.foreground }]}>
              {targetScope.workspaceId ? "当前工作区尚未初始化 Git 仓库" : "当前目录尚未初始化 Git 仓库"}
            </Text>
            {directoryLabel ? (
              <Text selectable numberOfLines={2} style={[uiStyles.mono, { fontSize: 12, color: colors.foregroundMuted, textAlign: "center" }]}>
                {directoryLabel}
              </Text>
            ) : null}
            <Caption colors={colors}>
              初始化后即可使用变更管理、分栏差异审阅、分支提交图、暂存及远程同步功能。
            </Caption>
            {actionError ? <Notice colors={colors} tone="danger" title="初始化失败">{actionError}</Notice> : null}
            <View style={uiStyles.actions}>
              <Button
                colors={colors}
                primary
                icon="GitBranchPlus"
                label="初始化 Git 仓库 (git init)"
                disabled={busy}
                onPress={() => void runMutation(() => runInitRepo(targetScope))}
              />
              <Button colors={colors} icon="RefreshCw" label="重新检测" disabled={busy} onPress={() => void refreshAll(false)} />
            </View>
          </View>
        </View>
      </View>
    );
  }

  const branchTitle = status?.detached
    ? `HEAD (${status.headOid?.slice(0, 7) ?? "detached"})`
    : status?.branch ?? (status?.unborn ? "main (未提交)" : "加载中…");

  return (
    <View
      style={[local.root, { backgroundColor: colors.surface0 }]}
      onLayout={({ nativeEvent: { layout: size } }) =>
        setSize((old) => (old.width === size.width && old.height === size.height ? old : { width: size.width, height: size.height }))
      }
    >
      <RepoWatcher key={scopeKey} targetScope={targetScope} onChanged={handleRepoChanged} onStateChange={setWatchState} />

      {/* Top VCS Command Bar */}
      <View style={[local.toolbar, tight && local.toolbarTight, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        <View style={[uiStyles.inline, local.leftCluster]}>
          {toolbarPrefix ? (
            <>
              {toolbarPrefix}
              {!tight ? <View style={[local.toolbarDivider, { backgroundColor: colors.border }]} /> : null}
            </>
          ) : null}
          {/* Current Branch Pill (JetBrains Branch Widget) */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`当前分支 ${branchTitle}，点击快速切换分支`}
            disabled={!status?.isGitRepo || busy}
            onPress={() => setModal({ kind: "quick-branch" })}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
              local.branchPill,
              {
                borderColor: status?.detached ? colors.statusWarning : colors.border,
                backgroundColor: pressed || hovered ? colors.surface2 : colors.surface0,
              },
            ]}
          >
            <Icon name="GitBranch" size={14} color={status?.detached ? colors.statusWarning : colors.accent} />
            <Text numberOfLines={1} style={[uiStyles.mono, local.branchPillText, { color: colors.foreground }]}>
              {branchTitle}
            </Text>
            {status && status.ahead > 0 ? (
              <Text style={[uiStyles.mono, uiStyles.tabular, local.abPill, { color: colors.statusSuccess }]}>↑{status.ahead}</Text>
            ) : null}
            {status && status.behind > 0 ? (
              <Text style={[uiStyles.mono, uiStyles.tabular, local.abPill, { color: colors.statusWarning }]}>↓{status.behind}</Text>
            ) : null}
            <Icon name="ChevronDown" size={12} color={colors.foregroundMuted} />
          </Pressable>

          {status && status.operationState !== "none" ? (
            <Badge colors={colors} tone="warning">
              {status.operationState.toUpperCase()}
            </Badge>
          ) : null}

          {!tight && watchState.status === "live" ? (
            <View style={uiStyles.inline}>
              <View style={[local.liveDot, { backgroundColor: colors.statusSuccess }]} />
            </View>
          ) : null}
        </View>

        <View style={uiStyles.actions}>
          {tight ? (
            <Button
              colors={colors}
              small
              icon="ShieldOff"
              iconOnly
              label={skipHooks ? "已开启：操作时跳过 Git Hook" : "操作时跳过 Git Hook"}
              warning={skipHooks}
              active={skipHooks}
              disabled={busy || !status?.isGitRepo}
              onPress={toggleSkipHooks}
            />
          ) : (
            <Chip
              colors={colors}
              label="跳过 Hook"
              icon="ShieldOff"
              tone="warning"
              active={skipHooks}
              disabled={busy || !status?.isGitRepo}
              onPress={toggleSkipHooks}
            />
          )}
          <Button
            colors={colors}
            small
            icon="CloudDownload"
            label={tight ? "" : "获取"}
            iconOnly={tight}
            disabled={busy || !status?.remotes.length}
            onPress={() => void runMutation(() => runFetch({ ...targetScope, prune: true }))}
          />
          <Button
            colors={colors}
            small
            icon="ArrowDown"
            label={tight ? "" : "拉取"}
            iconOnly={tight}
            badge={status && status.behind > 0 ? String(status.behind) : undefined}
            disabled={busy || !status?.remotes.length}
            onPress={() => setModal({ kind: "pull" })}
          />
          <Button
            colors={colors}
            small
            primary={Boolean(status && status.ahead > 0)}
            icon="ArrowUp"
            label={tight ? "" : "推送"}
            iconOnly={tight}
            badge={status && status.ahead > 0 ? String(status.ahead) : undefined}
            disabled={busy || !status?.remotes.length}
            onPress={() => setModal({ kind: "push" })}
          />
          {!tight ? (
            <Button
              colors={colors}
              small
              icon="GitCompare"
              label="比较"
              disabled={busy || !status?.isGitRepo || status.unborn}
              onPress={() => setModal({ kind: "compare" })}
            />
          ) : null}
          <Button
            colors={colors}
            small
            icon="GitBranchPlus"
            iconOnly={tight}
            label={tight ? "新建分支" : "新分支"}
            disabled={busy || !status?.isGitRepo || status.unborn}
            onPress={() => setModal({ kind: "new-branch" })}
          />
          <Button
            colors={colors}
            small
            icon="RefreshCw"
            iconOnly
            label="刷新仓库状态"
            disabled={busy}
            onPress={() => {
              void refreshAll(false);
              bumpDetailTick((n) => n + 1);
            }}
          />
        </View>
      </View>

      {/* Global Error Banner */}
      {statusError || actionError ? (
        <View style={local.alertWrap}>
          <Notice
            colors={colors}
            tone="danger"
            title={statusError ? "读取仓库状态失败" : "操作未完成"}
            action={<Button colors={colors} small label="关闭" onPress={() => { setStatusError(""); setActionError(""); }} />}
          >
            {statusError || actionError}
          </Notice>
        </View>
      ) : null}

      {/* Compact Area Tabs */}
      {compact ? (
        <PaneHead colors={colors} bar>
          <Tabs fill label="Git 工作台视图">
            <Tab fill colors={colors} label="变更" count={totalChanges || undefined} active={compactArea === "changes"} onPress={() => { setSideTab("changes"); setCompactArea("changes"); }} />
            <Tab fill colors={colors} label="Diff" active={compactArea === "diff"} onPress={() => setCompactArea("diff")} />
            <Tab fill colors={colors} label="分支" count={branches?.local.length || undefined} active={compactArea === "branches"} onPress={() => { setSideTab("branches"); setCompactArea("branches"); }} />
            <Tab fill colors={colors} label="暂存" count={stashes.length || undefined} active={compactArea === "stashes"} onPress={() => { setSideTab("stashes"); setCompactArea("stashes"); }} />
            <Tab fill colors={colors} label="提交图" active={compactArea === "graph"} onPress={() => setCompactArea("graph")} />
          </Tabs>
        </PaneHead>
      ) : null}

      {/* Upper Split Workspace (Sidebar + Main Diff Review) */}
      <View style={[local.upper, compact && compactArea === "graph" && local.hidden]}>
        {/* Left Sidebar: Changes / Branches / Stashes */}
        <View
          ref={sidebarPaneRef}
          style={[
            uiStyles.pane,
            !compact && { flexBasis: navWidth, flexGrow: 0, flexShrink: 0 },
            { borderColor: colors.border, backgroundColor: colors.surface1 },
            compact && compactArea !== "changes" && compactArea !== "branches" && compactArea !== "stashes" && local.hidden,
          ]}
        >
          {!compact ? (
            <PaneHead colors={colors}>
              <Tabs label="工作区导航">
                <Tab colors={colors} label="变更" count={totalChanges || undefined} active={sideTab === "changes"} onPress={() => setSideTab("changes")} />
                <Tab colors={colors} label="分支" count={branches?.local.length || undefined} active={sideTab === "branches"} onPress={() => setSideTab("branches")} />
                <Tab colors={colors} label="暂存" count={stashes.length || undefined} active={sideTab === "stashes"} onPress={() => setSideTab("stashes")} />
              </Tabs>
            </PaneHead>
          ) : null}

          {statusLoading && !status ? (
            <View style={local.center}><Loading /></View>
          ) : ((!compact && sideTab === "changes") || (compact && compactArea === "changes")) && status ? (
            <ChangesPane
              colors={colors}
              status={status}
              selected={currentWorkingSel}
              busy={busy}
              onSelect={handleSelectChange}
              onStagePaths={handleStagePaths}
              onStageAll={handleStageAll}
              onUnstagePaths={handleUnstagePaths}
              onUnstageAll={handleUnstageAll}
              onDiscard={handleOpenDiscardModal}
              onResolveConflict={handleResolveConflict}
              onOperationAction={handleOperationAction}
              skipHooks={skipHooks}
              onToggleSkipHooks={toggleSkipHooks}
              onCommit={handleCommit}
              onOpenStashModal={handleOpenStashModal}
            />
          ) : (!compact && sideTab === "branches") || (compact && compactArea === "branches") ? (
            <BranchesPane
              colors={colors}
              branches={branches}
              loading={branchesLoading}
              currentBranch={status?.branch}
              busy={busy}
              onNewBranch={() => setModal({ kind: "new-branch" })}
              onCheckout={handleCheckoutBranch}
              onMerge={(b) => setModal({ kind: "merge", sourceRef: b.name })}
              onRebase={(b) =>
                void runMutation(() => runRebase({ ...targetScope, ontoRef: b.name, action: "start", noVerify: skipHooks || undefined }))
              }
              onCompare={(b) => {
                setMainMode({ kind: "compare", baseRef: b.name, targetRef: status?.branch ?? "HEAD" });
                if (compact) setCompactArea("diff");
              }}
              onFilterLog={(b) => {
                setLogFilters((prev) => ({ ...prev, branch: b.name }));
                setDockTab("graph");
                setDockCollapsed(false);
                if (compact) setCompactArea("graph");
              }}
              onRename={(b) => setModal({ kind: "rename-branch", oldName: b.name })}
              onDelete={(b) => setModal({ kind: "delete-branch", name: b.name })}
              onCreateFrom={(b) => setModal({ kind: "new-branch", startPoint: b.name })}
            />
          ) : (
            <StashesPane
              colors={colors}
              stashes={stashes}
              loading={stashesLoading}
              selectedRef={activeStashRef}
              busy={busy}
              hasChanges={totalChanges > 0}
              onSaveStash={() => setModal({ kind: "stash-save" })}
              onSelectStash={handleSelectStash}
              onStashAction={(ref, action) =>
                void runMutation(
                  async () => {
                    const res = await runStashAction({ ...targetScope, ref, action });
                    if (action === "drop" && mainMode.kind === "stash" && mainMode.ref === ref) {
                      setMainMode({ kind: "working" });
                    }
                    return res;
                  },
                  { scope: "status-and-stash" },
                )
              }
            />
          )}
        </View>

        {/* Resizable Vertical Splitter between Sidebar and Main Column */}
        {!compact ? (
          <VerticalResizeHandle
            colors={colors}
            width={navWidth}
            min={minSidebar}
            max={maxSidebar}
            set={setSidebarWidth}
            targetRef={sidebarPaneRef}
            cssProp="flexBasis"
            label="调整工作区侧边栏宽度"
          />
        ) : null}

        {/* Main Column: Diff Review / Commit Inspector / Compare Inspector / Stash Inspector */}
        <View style={[uiStyles.pane, compact && compactArea !== "diff" && local.hidden]}>
          {mainMode.kind === "commit" ? (
            <CommitInspector
              colors={colors}
              detail={commitDetail}
              loading={commitDetailLoading}
              error={commitDetailError}
              selectedPath={mainMode.path}
              onSelectPath={(path) => setMainMode({ kind: "commit", hash: mainMode.hash, path })}
              compact={compact}
              narrow={narrowMain}
              filesWidth={inspectorFilesWidth}
              maxFilesWidth={maxInspectorFilesWidth}
              onChangeFilesWidth={setInspectorFilesWidth}
              viewMode={diffViewMode}
              onChangeViewMode={setDiffViewMode}
              ignoreWhitespace={ignoreWhitespace}
              onToggleIgnoreWhitespace={() => setIgnoreWhitespace((v) => !v)}
              busy={busy}
              onClose={() => setMainMode({ kind: "working" })}
              onCheckout={(hash) =>
                void runMutation(() => runCheckout({ ...targetScope, ref: hash, noVerify: skipHooks || undefined }))
              }
              onNewBranch={(hash) => setModal({ kind: "new-branch", startPoint: hash })}
              onCherryPick={(hash) =>
                void runMutation(() => runCherryPick({ ...targetScope, hash, action: "start", noVerify: skipHooks || undefined }))
              }
              onRevert={(hash) =>
                void runMutation(() => runRevertCommit({ ...targetScope, hash, action: "start", noVerify: skipHooks || undefined }))
              }
              onReset={(hash) => setModal({ kind: "reset", ref: hash, label: commitDetail?.commit.shortHash ?? hash.slice(0, 8) })}
              onCompareWithHead={(hash) => setMainMode({ kind: "compare", baseRef: hash, targetRef: "HEAD" })}
              onOpenFile={onOpenFile}
              onFilterFileHistory={filterLogByFile}
            />
          ) : mainMode.kind === "compare" ? (
            <CompareInspector
              colors={colors}
              compare={compareDetail}
              loading={compareLoading}
              error={compareError}
              selectedPath={mainMode.path}
              onSelectPath={(path) => setMainMode({ ...mainMode, path })}
              compact={compact}
              narrow={narrowMain}
              filesWidth={inspectorFilesWidth}
              maxFilesWidth={maxInspectorFilesWidth}
              onChangeFilesWidth={setInspectorFilesWidth}
              viewMode={diffViewMode}
              onChangeViewMode={setDiffViewMode}
              ignoreWhitespace={ignoreWhitespace}
              onToggleIgnoreWhitespace={() => setIgnoreWhitespace((v) => !v)}
              busy={busy}
              onSwap={() => setMainMode({ kind: "compare", baseRef: mainMode.targetRef, targetRef: mainMode.baseRef })}
              onChangeRefs={() => setModal({ kind: "compare", baseRef: mainMode.baseRef, targetRef: mainMode.targetRef })}
              onClose={() => setMainMode({ kind: "working" })}
              onOpenFile={onOpenFile}
              onFilterFileHistory={filterLogByFile}
            />
          ) : mainMode.kind === "stash" ? (
            <StashInspector
              colors={colors}
              detail={stashDetail}
              loading={stashDetailLoading}
              error={stashDetailError}
              selectedPath={mainMode.path}
              onSelectPath={(path) => setMainMode({ kind: "stash", ref: mainMode.ref, path })}
              compact={compact}
              narrow={narrowMain}
              filesWidth={inspectorFilesWidth}
              maxFilesWidth={maxInspectorFilesWidth}
              onChangeFilesWidth={setInspectorFilesWidth}
              viewMode={diffViewMode}
              onChangeViewMode={setDiffViewMode}
              ignoreWhitespace={ignoreWhitespace}
              onToggleIgnoreWhitespace={() => setIgnoreWhitespace((v) => !v)}
              busy={busy}
              onApply={() => void runMutation(() => runStashAction({ ...targetScope, ref: mainMode.ref, action: "apply" }), { scope: "status-and-stash" })}
              onPop={() =>
                void runMutation(
                  async () => {
                    const res = await runStashAction({ ...targetScope, ref: mainMode.ref, action: "pop" });
                    setMainMode({ kind: "working" });
                    return res;
                  },
                  { scope: "status-and-stash" },
                )
              }
              onDrop={() =>
                void runMutation(
                  async () => {
                    const res = await runStashAction({ ...targetScope, ref: mainMode.ref, action: "drop" });
                    setMainMode({ kind: "working" });
                    return res;
                  },
                  { scope: "status-and-stash" },
                )
              }
              onClose={() => setMainMode({ kind: "working" })}
            />
          ) : (
            <DiffViewer
              colors={colors}
              diff={workingDiff}
              loading={workingDiffLoading}
              error={workingDiffError}
              scope={currentWorkingSel?.scope ?? "readonly"}
              compact={compact}
              narrow={narrowMain}
              viewMode={diffViewMode}
              onChangeViewMode={setDiffViewMode}
              ignoreWhitespace={ignoreWhitespace}
              onToggleIgnoreWhitespace={handleToggleIgnoreWhitespace}
              busy={busy}
              onStageFile={handleStageCurrentFile}
              onUnstageFile={handleUnstageCurrentFile}
              onDiscardFile={handleDiscardCurrentFile}
              onApplyHunk={handleApplyHunk}
              onOpenFile={onOpenFile}
              onFilterFileHistory={filterLogByFile}
              onResolveConflict={handleResolveCurrentConflict}
            />
          )}
        </View>
      </View>

      {/* Resizable Bottom Dock: Commit Graph (Desktop) / Full View (Compact Graph Tab) */}
      {!compact && !dockCollapsed ? (
        <ResizeHandle
          colors={colors}
          height={effectiveDock}
          min={minDock}
          max={maxDock}
          set={setDockHeight}
          targetRef={dockPaneRef}
        />
      ) : null}

      {!compact || compactArea === "graph" ? (
        <CommitGraphDock
          colors={colors}
          containerRef={dockPaneRef}
          height={compact ? undefined : effectiveDock}
          collapsed={!compact && dockCollapsed}
          onToggleCollapse={handleToggleDockCollapse}
          compact={compact}
          dockTab={dockTab}
          onChangeDockTab={setDockTab}
          commits={commits}
          hasMore={hasMoreCommits}
          loading={logLoading}
          error={logError}
          selectedHash={activeCommitHash}
          onSelectCommit={handleSelectCommit}
          filters={logFilters}
          onChangeFilters={handleChangeLogFilters}
          onResetFilters={handleResetLogFilters}
          branches={branches}
          activeBranch={status?.branch}
          onLoadMore={handleLoadMoreCommits}
          onRefresh={handleRefreshLog}
          consoleEntries={consoleEntries}
          consoleBusy={busy}
          onClearConsole={handleClearConsole}
          onRefreshConsole={handleRefreshConsole}
        />
      ) : null}

      {/* Focused Git Action Modals */}
      <GitModals
        colors={colors}
        modal={modal}
        onClose={handleCloseModal}
        busy={busy}
        currentBranch={status?.branch}
        remotes={status?.remotes ?? []}
        branches={branches}
        skipHooks={skipHooks}
        onCreateBranch={(name, startPoint, checkout) =>
          void runMutation(
            () => runCreateBranch({ ...targetScope, name, startPoint, checkout, noVerify: skipHooks || undefined }),
            { closeModal: true, scope: "all" },
          )
        }
        onRenameBranch={(oldName, newName) =>
          void runMutation(() => runRenameBranch({ ...targetScope, oldName, newName }), { closeModal: true, scope: "all" })
        }
        onDeleteBranch={(name, force) =>
          void runMutation(() => runDeleteBranch({ ...targetScope, name, force }), { closeModal: true, scope: "all" })
        }
        onDiscard={(items) =>
          void runMutation(() => runDiscard({ ...targetScope, items }), { closeModal: true, scope: "status" })
        }
        onReset={(ref, mode) =>
          void runMutation(() => runReset({ ...targetScope, ref, mode }), { closeModal: true, scope: "all" })
        }
        onPush={(opts) =>
          void runMutation(
            () =>
              runPush({
                ...targetScope,
                remote: opts.remote,
                setUpstream: opts.setUpstream,
                forceWithLease: opts.forceWithLease,
                noVerify: opts.noVerify || undefined,
              }),
            { closeModal: true, scope: "all" },
          )
        }
        onPull={(opts) =>
          void runMutation(
            () =>
              runPull({
                ...targetScope,
                remote: opts.remote,
                rebase: opts.rebase,
                noVerify: opts.noVerify || undefined,
              }),
            { closeModal: true, scope: "all" },
          )
        }
        onMerge={(sourceRef, noFastForward, noVerify) =>
          void runMutation(
            () =>
              runMerge({
                ...targetScope,
                sourceRef,
                noFastForward,
                noVerify: noVerify || undefined,
                action: "start",
              }),
            { closeModal: true, scope: "all" },
          )
        }
        onCompare={(baseRef, targetRef) => {
          setMainMode({ kind: "compare", baseRef, targetRef });
          setModal({ kind: "none" });
          if (compact) setCompactArea("diff");
        }}
        onStashSave={(message, includeUntracked) =>
          void runMutation(() => runStashSave({ ...targetScope, message: message || undefined, includeUntracked }), {
            closeModal: true,
            scope: "status-and-stash",
          })
        }
        onCheckoutBranch={handleCheckoutBranch}
        onOpenNewBranch={() => setModal({ kind: "new-branch" })}
      />
    </View>
  );
}

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden" },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    minHeight: 46,
    flexShrink: 0,
    borderBottomWidth: 1,
    flexWrap: "wrap",
  },
  toolbarTight: { paddingHorizontal: 6, gap: 6 },
  toolbarDivider: { width: 1, height: 18, flexShrink: 0 },
  leftCluster: { flex: 1, minWidth: 120 },
  branchPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 6,
    height: 30,
    paddingHorizontal: 9,
    maxWidth: 260,
  },
  branchPillText: { fontSize: 12.5, fontWeight: "700", flexShrink: 1 },
  abPill: { fontSize: 11, fontWeight: "700" },
  liveDot: { width: 7, height: 7, borderRadius: 4 },
  alertWrap: { padding: 8, paddingBottom: 0 },
  upper: { flex: 1, minHeight: 0, flexDirection: "row" },
  hidden: { display: "none" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  nonGit: { alignItems: "center", justifyContent: "center", padding: 24 },
  nonGitCard: {
    width: "100%",
    maxWidth: 440,
    borderRadius: 10,
    borderWidth: 1,
    padding: 24,
    alignItems: "center",
    gap: 12,
  },
});
