import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  useActionHandler,
  useActionScope,
  useRpc,
  useSubscription,
  useWorkspaceLayout,
  type PluginSubscriptionState,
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
  OperationState,
  RepoStatus,
  StashDetailResult,
  StashItem,
} from "../shared/contracts";
import { BranchesPane } from "./branches-pane.tsx";
import { ChangesPane, type DiscardTargetItem, type SelectedChange } from "./changes-pane.tsx";
import { CommitGraphDock, type DockTab, type LogFilters } from "./commit-graph.tsx";
import { CommitInspector, CompareInspector, StashInspector } from "./commit-inspector.tsx";
import { DiffViewer, type DiffViewMode } from "./diff-viewer.tsx";
import { GitModals, type ModalState } from "./modals.tsx";
import { StashesPane } from "./stashes-pane.tsx";
import { Badge, Button, Caption, Notice, PaneHead, ResizeHandle, Tab, Tabs, VerticalResizeHandle, clampNumber, errorMessage, uiStyles } from "./ui.tsx";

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

function RepoWatcher({
  workspaceId,
  onChanged,
  onStateChange,
}: {
  workspaceId: string;
  onChanged(): void;
  onStateChange(state: PluginSubscriptionState): void;
}) {
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const state = useSubscription(rpc.watchRepoSub, { workspaceId }, () => {
    onChangedRef.current();
  });
  useEffect(() => {
    onStateChange(state);
  }, [state, onStateChange]);
  return null;
}

export function GitPanel(props: PluginWorkspacePanelProps<GitPanelParams>) {
  return <GitWorkbench key={JSON.stringify([props.host.id, props.workspaceId])} {...props} />;
}

function GitWorkbench({
  workspaceId,
  params,
  revision,
  layout,
  theme: { colors },
  tab,
}: PluginWorkspacePanelProps<GitPanelParams>) {
  const toast = useToast();
  const workspaceLayout = useWorkspaceLayout(workspaceId);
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

  // Commit composer state
  const [commitMessage, setCommitMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [stageAllOnCommit, setStageAllOnCommit] = useState(true);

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

  // Persist tab UI preferences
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
    lastSaved.current = serialized;
    try {
      tabRef.current?.setState(next);
    } catch {}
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

  // Core data loaders
  const loadConsole = useCallback(async () => {
    try {
      const res = await getConsoleLog({ workspaceId });
      setConsoleEntries(res.entries);
    } catch {}
  }, [getConsoleLog, workspaceId]);

  const loadLog = useCallback(
    async (opts: { append?: boolean; skip?: number } = {}) => {
      setLogLoading(true);
      setLogError("");
      try {
        const trimmedBranch = logFilters.branch.trim();
        const res = await getLog({
          workspaceId,
          all: trimmedBranch === "",
          ref: trimmedBranch && trimmedBranch !== "HEAD" ? trimmedBranch : undefined,
          firstParent: logFilters.firstParent,
          search: logFilters.search.trim() || undefined,
          author: logFilters.author.trim() || undefined,
          path: logFilters.path.trim() || undefined,
          commit: logFilters.commit.trim() || undefined,
          limit: 80,
          skip: opts.skip ?? 0,
        });
        setCommits((prev) => (opts.append ? [...prev, ...res.commits] : res.commits));
        setHasMoreCommits(res.hasMore);
      } catch (err) {
        setLogError(errorMessage(err));
      } finally {
        setLogLoading(false);
      }
    },
    [getLog, workspaceId, logFilters],
  );

  const refreshAll = useCallback(
    async (silent = false) => {
      if (!silent) setStatusLoading(true);
      setStatusError("");
      try {
        const st = await getStatus({ workspaceId });
        setStatus(st);
        void loadConsole();
        if (!st.isGitRepo) {
          setBranches(undefined);
          setStashes([]);
          setCommits([]);
          setHasMoreCommits(false);
          return;
        }
        setBranchesLoading(true);
        setStashesLoading(true);
        await Promise.all([
          getBranches({ workspaceId })
            .then(setBranches)
            .catch(() => {})
            .finally(() => setBranchesLoading(false)),
          getStashes({ workspaceId })
            .then((r) => setStashes(r.stashes))
            .catch(() => {})
            .finally(() => setStashesLoading(false)),
          loadLog({ append: false, skip: 0 }),
        ]);
      } catch (err) {
        setStatusError(errorMessage(err));
      } finally {
        setStatusLoading(false);
      }
    },
    [getStatus, getBranches, getStashes, loadLog, loadConsole, workspaceId],
  );

  // Initial load & log filter reactive reload
  useEffect(() => {
    void refreshAll(false);
  }, [refreshAll]);

  // Reload log when filters change (debounced for text inputs)
  const logFilterReady = useRef(false);
  useEffect(() => {
    if (!logFilterReady.current) {
      logFilterReady.current = true;
      return;
    }
    if (!status?.isGitRepo) return;
    const hasText = Boolean(logFilters.search || logFilters.author || logFilters.path || logFilters.commit);
    const timer = setTimeout(() => {
      void loadLog({ append: false, skip: 0 });
    }, hasText ? 240 : 0);
    return () => clearTimeout(timer);
  }, [logFilters, loadLog, status?.isGitRepo]);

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
        workspaceId,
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
        workspaceId,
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
        workspaceId,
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
        workspaceId,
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
    workspaceId,
    getDiff,
    getCommitDetail,
    getCompare,
    getStashDetail,
  ]);

  // Real-time repo change callback
  const handleRepoChanged = useCallback(() => {
    void refreshAll(true);
    bumpDetailTick((n) => n + 1);
  }, [refreshAll]);

  // Mutation helper
  const runMutation = useCallback(
    async (task: () => Promise<{ message: string; conflicted?: boolean } | void>, closeModal = false) => {
      if (busy) return;
      setBusy(true);
      setActionError("");
      try {
        const res = await task();
        if (closeModal) setModal({ kind: "none" });
        if (res?.message) {
          toast.show(res.message, { variant: res.conflicted ? "warning" : "success" });
        }
        await refreshAll(true);
        bumpDetailTick((n) => n + 1);
      } catch (err) {
        const msg = errorMessage(err);
        setActionError(msg);
        toast.error(msg);
        void loadConsole();
      } finally {
        setBusy(false);
      }
    },
    [busy, toast, refreshAll, loadConsole],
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

  // Open file in Paseo native File Panel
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

  // Amend toggle auto-populates last commit message
  const handleToggleAmend = () => {
    const next = !amend;
    setAmend(next);
    if (next && !commitMessage.trim() && status?.lastCommitSubject) {
      const full = status.lastCommitBody
        ? `${status.lastCommitSubject}\n\n${status.lastCommitBody}`
        : status.lastCommitSubject;
      setCommitMessage(full);
    }
  };

  // Handlers
  const handleSelectChange = (sel: SelectedChange) => {
    setMainMode({ kind: "working", selection: sel });
    if (compact) setCompactArea("diff");
  };

  const handleSelectCommit = (commit: CommitItem) => {
    setMainMode({ kind: "commit", hash: commit.hash });
    if (compact) setCompactArea("diff");
  };

  const handleSelectStash = (stash: StashItem) => {
    setMainMode({ kind: "stash", ref: stash.ref });
    if (compact) setCompactArea("diff");
  };

  const handleCheckoutBranch = (branch: BranchInfo) => {
    void runMutation(async () => {
      if (branch.kind === "remote") {
        const slash = branch.name.indexOf("/");
        const localName = slash > 0 ? branch.name.slice(slash + 1) : branch.name;
        const alreadyExists = branches?.local.some((b) => b.name === localName);
        if (alreadyExists) {
          return runCheckout({ workspaceId, ref: localName });
        }
        return runCheckout({ workspaceId, ref: branch.name, createBranch: localName, trackRemote: true });
      }
      return runCheckout({ workspaceId, ref: branch.name });
    }, true);
  };

  const handleOperationAction = (op: Exclude<OperationState, "none">, action: "continue" | "abort" | "skip") => {
    void runMutation(async () => {
      if (op === "merging") return runMerge({ workspaceId, action: action === "skip" ? "abort" : action });
      if (op === "rebasing") return runRebase({ workspaceId, action });
      if (op === "cherry-picking") return runCherryPick({ workspaceId, action: action === "skip" ? "abort" : action });
      return runRevertCommit({ workspaceId, action: action === "skip" ? "abort" : action });
    });
  };

  const handleCommit = (pushAfter: boolean) => {
    const shouldStageAll = stageAllOnCommit && (status?.staged.length ?? 0) === 0 && !amend;
    void runMutation(async () => {
      const res = await runCommit({
        workspaceId,
        message: commitMessage.trim(),
        amend,
        stageAll: shouldStageAll,
        push: pushAfter,
      });
      setCommitMessage("");
      setAmend(false);
      if (pushAfter && res.pushed === false) {
        return { message: `${res.message}：${res.pushMessage ?? ""}`, conflicted: true };
      }
      return { message: res.message };
    });
  };

  // Non-Git repository state
  if (!statusLoading && status && !status.isGitRepo) {
    return (
      <View style={[local.root, local.nonGit, { backgroundColor: colors.surface0 }]}>
        <View style={[local.nonGitCard, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
          <Icon name="GitBranch" size={32} color={colors.accent} />
          <Text style={[uiStyles.label, { fontSize: 16, fontWeight: "700", color: colors.foreground }]}>
            当前工作区尚未初始化 Git 仓库
          </Text>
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
              onPress={() => void runMutation(() => runInitRepo({ workspaceId }))}
            />
            <Button colors={colors} icon="RefreshCw" label="重新检测" disabled={busy} onPress={() => void refreshAll(false)} />
          </View>
        </View>
      </View>
    );
  }

  const branchTitle = status?.detached
    ? `HEAD (${status.headOid?.slice(0, 7) ?? "detached"})`
    : status?.branch ?? (status?.unborn ? "main (未提交)" : "加载中…");

  const currentWorkingSel = mainMode.kind === "working" ? mainMode.selection : undefined;
  const activeCommitHash = mainMode.kind === "commit" ? mainMode.hash : undefined;
  const activeStashRef = mainMode.kind === "stash" ? mainMode.ref : undefined;

  return (
    <View
      style={[local.root, { backgroundColor: colors.surface0 }]}
      onLayout={({ nativeEvent: { layout: size } }) =>
        setSize((old) => (old.width === size.width && old.height === size.height ? old : { width: size.width, height: size.height }))
      }
    >
      <RepoWatcher workspaceId={workspaceId} onChanged={handleRepoChanged} onStateChange={setWatchState} />

      {/* Top VCS Command Bar */}
      <View style={[local.toolbar, tight && local.toolbarTight, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        <View style={[uiStyles.inline, local.leftCluster]}>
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
          <Button
            colors={colors}
            small
            icon="CloudDownload"
            label={tight ? "" : "获取"}
            iconOnly={tight}
            disabled={busy || !status?.remotes.length}
            onPress={() => void runMutation(() => runFetch({ workspaceId, prune: true }))}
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
              onStagePaths={(paths) => void runMutation(() => runStage({ workspaceId, paths }))}
              onStageAll={() => void runMutation(() => runStage({ workspaceId, paths: "all" }))}
              onUnstagePaths={(paths) => void runMutation(() => runUnstage({ workspaceId, paths }))}
              onUnstageAll={() => void runMutation(() => runUnstage({ workspaceId, paths: "all" }))}
              onDiscard={(items: DiscardTargetItem[]) => setModal({ kind: "discard", items })}
              onResolveConflict={(path, strategy) =>
                void runMutation(() => runResolveConflict({ workspaceId, path, strategy }))
              }
              onOperationAction={handleOperationAction}
              commitMessage={commitMessage}
              onChangeCommitMessage={setCommitMessage}
              amend={amend}
              onToggleAmend={handleToggleAmend}
              stageAllOnCommit={stageAllOnCommit}
              onToggleStageAllOnCommit={() => setStageAllOnCommit((v) => !v)}
              onCommit={handleCommit}
              onOpenStashModal={() => setModal({ kind: "stash-save" })}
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
              onRebase={(b) => void runMutation(() => runRebase({ workspaceId, ontoRef: b.name, action: "start" }))}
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
                void runMutation(async () => {
                  const res = await runStashAction({ workspaceId, ref, action });
                  if (action === "drop" && mainMode.kind === "stash" && mainMode.ref === ref) {
                    setMainMode({ kind: "working" });
                  }
                  return res;
                })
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
              onCheckout={(hash) => void runMutation(() => runCheckout({ workspaceId, ref: hash }))}
              onNewBranch={(hash) => setModal({ kind: "new-branch", startPoint: hash })}
              onCherryPick={(hash) => void runMutation(() => runCherryPick({ workspaceId, hash, action: "start" }))}
              onRevert={(hash) => void runMutation(() => runRevertCommit({ workspaceId, hash, action: "start" }))}
              onReset={(hash) => setModal({ kind: "reset", ref: hash, label: commitDetail?.commit.shortHash ?? hash.slice(0, 8) })}
              onCompareWithHead={(hash) => setMainMode({ kind: "compare", baseRef: hash, targetRef: "HEAD" })}
              onOpenFile={openFileInPaseo}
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
              onOpenFile={openFileInPaseo}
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
              onApply={() => void runMutation(() => runStashAction({ workspaceId, ref: mainMode.ref, action: "apply" }))}
              onPop={() =>
                void runMutation(async () => {
                  const res = await runStashAction({ workspaceId, ref: mainMode.ref, action: "pop" });
                  setMainMode({ kind: "working" });
                  return res;
                })
              }
              onDrop={() =>
                void runMutation(async () => {
                  const res = await runStashAction({ workspaceId, ref: mainMode.ref, action: "drop" });
                  setMainMode({ kind: "working" });
                  return res;
                })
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
              onToggleIgnoreWhitespace={() => setIgnoreWhitespace((v) => !v)}
              busy={busy}
              onStageFile={
                currentWorkingSel
                  ? () => void runMutation(() => runStage({ workspaceId, paths: [currentWorkingSel.path] }))
                  : undefined
              }
              onUnstageFile={
                currentWorkingSel
                  ? () => void runMutation(() => runUnstage({ workspaceId, paths: [currentWorkingSel.path] }))
                  : undefined
              }
              onDiscardFile={
                currentWorkingSel
                  ? () =>
                      setModal({
                        kind: "discard",
                        items: [{ path: currentWorkingSel.path, untracked: currentWorkingSel.scope === "untracked" }],
                      })
                  : undefined
              }
              onApplyHunk={(patch, mode) => void runMutation(() => runApplyHunk({ workspaceId, patch, mode }))}
              onOpenFile={openFileInPaseo}
              onFilterFileHistory={filterLogByFile}
              onResolveConflict={
                currentWorkingSel?.scope === "conflicted"
                  ? (strategy) =>
                      void runMutation(() => runResolveConflict({ workspaceId, path: currentWorkingSel.path, strategy }))
                  : undefined
              }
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
        />
      ) : null}

      {!compact || compactArea === "graph" ? (
        <CommitGraphDock
          colors={colors}
          height={compact ? undefined : effectiveDock}
          collapsed={!compact && dockCollapsed}
          onToggleCollapse={() => setDockCollapsed((c) => !c)}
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
          onChangeFilters={(patch) => setLogFilters((prev) => ({ ...prev, ...patch }))}
          onResetFilters={() =>
            setLogFilters({ branch: "", search: "", author: "", path: "", commit: "", firstParent: false })
          }
          branches={branches}
          activeBranch={status?.branch}
          onLoadMore={() => void loadLog({ append: true, skip: commits.length })}
          onRefresh={() => void loadLog({ append: false, skip: 0 })}
          consoleEntries={consoleEntries}
          consoleBusy={busy}
          onClearConsole={() => void runMutation(() => clearConsoleLog({ workspaceId }))}
          onRefreshConsole={() => void loadConsole()}
        />
      ) : null}

      {/* Focused Git Action Modals */}
      <GitModals
        colors={colors}
        modal={modal}
        onClose={() => setModal({ kind: "none" })}
        busy={busy}
        currentBranch={status?.branch}
        remotes={status?.remotes ?? []}
        branches={branches}
        onCreateBranch={(name, startPoint, checkout) =>
          void runMutation(() => runCreateBranch({ workspaceId, name, startPoint, checkout }), true)
        }
        onRenameBranch={(oldName, newName) =>
          void runMutation(() => runRenameBranch({ workspaceId, oldName, newName }), true)
        }
        onDeleteBranch={(name, force) =>
          void runMutation(() => runDeleteBranch({ workspaceId, name, force }), true)
        }
        onDiscard={(items) =>
          void runMutation(() => runDiscard({ workspaceId, items }), true)
        }
        onReset={(ref, mode) =>
          void runMutation(() => runReset({ workspaceId, ref, mode }), true)
        }
        onPush={(opts) =>
          void runMutation(() => runPush({ workspaceId, ...opts }), true)
        }
        onPull={(opts) =>
          void runMutation(() => runPull({ workspaceId, ...opts }), true)
        }
        onMerge={(sourceRef, noFastForward) =>
          void runMutation(() => runMerge({ workspaceId, sourceRef, noFastForward, action: "start" }), true)
        }
        onCompare={(baseRef, targetRef) => {
          setMainMode({ kind: "compare", baseRef, targetRef });
          setModal({ kind: "none" });
          if (compact) setCompactArea("diff");
        }}
        onStashSave={(message, includeUntracked) =>
          void runMutation(() => runStashSave({ workspaceId, message: message || undefined, includeUntracked }), true)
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
