import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

const workspaceId = z.string().min(1).max(256);
const directoryPath = z.string().min(1).max(2048);
export const targetScopeSchema = z.object({
  workspaceId: workspaceId.optional(),
  directory: directoryPath.optional(),
});
export type GitTargetScope = z.infer<typeof targetScopeSchema>;
const targetScope = targetScopeSchema.shape;
const relPath = z.string().min(1).max(2048);
const refName = z.string().min(1).max(512);

export const fileStatusKindSchema = z.enum([
  "modified",
  "added",
  "deleted",
  "renamed",
  "copied",
  "typechange",
  "untracked",
  "conflicted",
]);
export type FileStatusKind = z.infer<typeof fileStatusKindSchema>;

export const fileChangeSchema = z.object({
  path: z.string(),
  oldPath: z.string().optional(),
  status: fileStatusKindSchema,
  code: z.string(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  binary: z.boolean().optional(),
});
export type FileChange = z.infer<typeof fileChangeSchema>;

export const operationStateSchema = z.enum([
  "none",
  "merging",
  "rebasing",
  "cherry-picking",
  "reverting",
]);
export type OperationState = z.infer<typeof operationStateSchema>;

export const repoStatusSchema = z.object({
  isGitRepo: z.boolean(),
  repoRoot: z.string().optional(),
  branch: z.string().optional(),
  headOid: z.string().optional(),
  detached: z.boolean(),
  unborn: z.boolean(),
  upstream: z.string().optional(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  operationState: operationStateSchema,
  staged: z.array(fileChangeSchema),
  unstaged: z.array(fileChangeSchema),
  untracked: z.array(fileChangeSchema),
  conflicted: z.array(fileChangeSchema),
  remotes: z.array(z.string()),
  lastCommitSubject: z.string().optional(),
  lastCommitBody: z.string().optional(),
});
export type RepoStatus = z.infer<typeof repoStatusSchema>;

export const branchInfoSchema = z.object({
  name: z.string(),
  fullName: z.string(),
  kind: z.enum(["local", "remote", "tag"]),
  remote: z.string().optional(),
  current: z.boolean(),
  oid: z.string(),
  shortOid: z.string(),
  upstream: z.string().optional(),
  ahead: z.number().int().nonnegative().optional(),
  behind: z.number().int().nonnegative().optional(),
  subject: z.string(),
  authorDate: z.number().int().nonnegative(),
});
export type BranchInfo = z.infer<typeof branchInfoSchema>;

export const branchListSchema = z.object({
  local: z.array(branchInfoSchema),
  remote: z.array(branchInfoSchema),
  tags: z.array(branchInfoSchema),
  localTruncated: z.boolean().optional(),
  remoteTruncated: z.boolean().optional(),
  tagsTruncated: z.boolean().optional(),
});
export type BranchList = z.infer<typeof branchListSchema>;

export const commitRefSchema = z.object({
  name: z.string(),
  kind: z.enum(["head", "local", "remote", "tag"]),
});
export type CommitRef = z.infer<typeof commitRefSchema>;

export const commitItemSchema = z.object({
  hash: z.string(),
  shortHash: z.string(),
  parents: z.array(z.string()),
  authorName: z.string(),
  authorEmail: z.string(),
  authorDate: z.number().int().nonnegative(),
  subject: z.string(),
  body: z.string(),
  refs: z.array(commitRefSchema),
});
export type CommitItem = z.infer<typeof commitItemSchema>;

export const logResultSchema = z.object({
  commits: z.array(commitItemSchema),
  hasMore: z.boolean(),
});
export type LogResult = z.infer<typeof logResultSchema>;

export const diffResultSchema = z.object({
  path: z.string(),
  oldPath: z.string().optional(),
  raw: z.string(),
  binary: z.boolean(),
  truncated: z.boolean(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  emptyReason: z.string().optional(),
});
export type DiffResult = z.infer<typeof diffResultSchema>;

export const commitDetailResultSchema = z.object({
  commit: commitItemSchema,
  files: z.array(fileChangeSchema),
  diff: diffResultSchema.optional(),
});
export type CommitDetailResult = z.infer<typeof commitDetailResultSchema>;

export const compareResultSchema = z.object({
  baseRef: z.string(),
  targetRef: z.string(),
  commits: z.array(commitItemSchema),
  files: z.array(fileChangeSchema),
  diff: diffResultSchema.optional(),
});
export type CompareResult = z.infer<typeof compareResultSchema>;

export const stashItemSchema = z.object({
  ref: z.string(),
  index: z.number().int().nonnegative(),
  hash: z.string(),
  shortHash: z.string(),
  branch: z.string(),
  message: z.string(),
  date: z.number().int().nonnegative(),
});
export type StashItem = z.infer<typeof stashItemSchema>;

export const stashListSchema = z.object({
  stashes: z.array(stashItemSchema),
});
export type StashList = z.infer<typeof stashListSchema>;

export const stashDetailResultSchema = z.object({
  stash: stashItemSchema,
  files: z.array(fileChangeSchema),
  diff: diffResultSchema.optional(),
});
export type StashDetailResult = z.infer<typeof stashDetailResultSchema>;

export const actionMessageSchema = z.object({
  message: z.string(),
  conflicted: z.boolean().optional(),
});
export type ActionMessage = z.infer<typeof actionMessageSchema>;

export const commitResultSchema = z.object({
  hash: z.string(),
  message: z.string(),
  pushed: z.boolean().optional(),
  pushMessage: z.string().optional(),
});
export type CommitResult = z.infer<typeof commitResultSchema>;

export const repoWatchEventSchema = z.object({
  kind: z.literal("changed"),
  seq: z.number().int().nonnegative(),
  reason: z.string(),
});
export type RepoWatchEvent = z.infer<typeof repoWatchEventSchema>;

export const consoleEntrySchema = z.object({
  id: z.string(),
  timestamp: z.number().int().nonnegative(),
  command: z.string(),
  exitCode: z.number().int(),
  durationMs: z.number().int().nonnegative(),
  stdout: z.string(),
  stderr: z.string(),
  ok: z.boolean(),
});
export type GitConsoleEntry = z.infer<typeof consoleEntrySchema>;

export const consoleLogResultSchema = z.object({
  entries: z.array(consoleEntrySchema),
});
export type GitConsoleLogResult = z.infer<typeof consoleLogResultSchema>;

export const recentDirectoryEntrySchema = z.object({
  path: directoryPath,
  name: z.string().min(1).max(256),
  exists: z.boolean(),
  isGitRepo: z.boolean().optional(),
});
export type RecentDirectoryEntry = z.infer<typeof recentDirectoryEntrySchema>;

export const projectDirectoryEntrySchema = z.object({
  path: directoryPath,
  name: z.string().min(1).max(256),
  projectName: z.string().max(256).optional(),
  kind: z.enum(["project", "workspace"]),
  projectKind: z.enum(["git", "non_git", "directory"]).optional(),
  workspaceId: workspaceId.optional(),
  exists: z.boolean(),
  isGitRepo: z.boolean().optional(),
});
export type ProjectDirectoryEntry = z.infer<typeof projectDirectoryEntrySchema>;

export const directoryStateResultSchema = z.object({
  lastDirectory: directoryPath.optional(),
  lastDirectoryValid: z.boolean(),
  homePath: directoryPath,
  recentDirectories: z.array(recentDirectoryEntrySchema),
  projects: z.array(projectDirectoryEntrySchema),
});
export type DirectoryStateResult = z.infer<typeof directoryStateResultSchema>;

export const selectDirectoryResultSchema = z.object({
  directory: directoryPath,
  name: z.string().min(1).max(256),
  recentDirectories: z.array(recentDirectoryEntrySchema),
});
export type SelectDirectoryResult = z.infer<typeof selectDirectoryResultSchema>;

export const browseDirectoryEntrySchema = z.object({
  name: z.string().min(1).max(512),
  path: directoryPath,
  isGitRepo: z.boolean().optional(),
});
export type BrowseDirectoryEntry = z.infer<typeof browseDirectoryEntrySchema>;

export const browseDirectoryResultSchema = z.object({
  currentPath: directoryPath,
  parentPath: directoryPath.nullable(),
  homePath: directoryPath,
  breadcrumbs: z.array(z.object({ name: z.string().min(1).max(512), path: directoryPath })),
  entries: z.array(browseDirectoryEntrySchema),
  truncated: z.boolean(),
});
export type BrowseDirectoryResult = z.infer<typeof browseDirectoryResultSchema>;

// Directory selection & persistence (Sidebar Screen)
export const directoryStateRpc = defineRpc({
  name: "git-workbench.directory-state",
  input: z.object({}),
  output: directoryStateResultSchema,
});

export const selectDirectoryRpc = defineRpc({
  name: "git-workbench.select-directory",
  input: z.object({ directory: directoryPath }),
  output: selectDirectoryResultSchema,
});

export const browseDirectoryRpc = defineRpc({
  name: "git-workbench.browse-directory",
  input: z.object({
    path: z.string().max(2048).optional(),
    showHidden: z.boolean().optional(),
  }),
  output: browseDirectoryResultSchema,
});

// Queries
export const statusRpc = defineRpc({
  name: "git-workbench.status",
  input: z.object({ ...targetScope }),
  output: repoStatusSchema,
});

export const branchesRpc = defineRpc({
  name: "git-workbench.branches",
  input: z.object({ ...targetScope }),
  output: branchListSchema,
});

export const logRpc = defineRpc({
  name: "git-workbench.log",
  input: z.object({
    ...targetScope,
    ref: refName.optional(),
    all: z.boolean().optional(),
    limit: z.number().int().min(1).max(300).optional(),
    skip: z.number().int().min(0).max(10000).optional(),
    search: z.string().max(256).optional(),
    author: z.string().max(256).optional(),
    path: relPath.optional(),
    commit: z.string().max(128).optional(),
    firstParent: z.boolean().optional(),
  }),
  output: logResultSchema,
});

export const diffRpc = defineRpc({
  name: "git-workbench.diff",
  input: z.object({
    ...targetScope,
    scope: z.enum(["unstaged", "staged", "untracked", "conflicted"]),
    path: relPath,
    ignoreWhitespace: z.boolean().optional(),
  }),
  output: diffResultSchema,
});

export const commitDetailRpc = defineRpc({
  name: "git-workbench.commit-detail",
  input: z.object({
    ...targetScope,
    hash: refName,
    path: relPath.optional(),
    ignoreWhitespace: z.boolean().optional(),
  }),
  output: commitDetailResultSchema,
});

export const compareRpc = defineRpc({
  name: "git-workbench.compare",
  input: z.object({
    ...targetScope,
    baseRef: refName,
    targetRef: refName,
    path: relPath.optional(),
    ignoreWhitespace: z.boolean().optional(),
  }),
  output: compareResultSchema,
});

export const stashesRpc = defineRpc({
  name: "git-workbench.stashes",
  input: z.object({ ...targetScope }),
  output: stashListSchema,
});

export const stashDetailRpc = defineRpc({
  name: "git-workbench.stash-detail",
  input: z.object({
    ...targetScope,
    ref: refName,
    path: relPath.optional(),
    ignoreWhitespace: z.boolean().optional(),
  }),
  output: stashDetailResultSchema,
});

// Mutations
export const initRepoRpc = defineRpc({
  name: "git-workbench.init-repo",
  input: z.object({ ...targetScope }),
  output: actionMessageSchema,
});

export const stageRpc = defineRpc({
  name: "git-workbench.stage",
  input: z.object({
    ...targetScope,
    paths: z.union([z.literal("all"), z.array(relPath).min(1).max(500)]),
  }),
  output: actionMessageSchema,
});

export const unstageRpc = defineRpc({
  name: "git-workbench.unstage",
  input: z.object({
    ...targetScope,
    paths: z.union([z.literal("all"), z.array(relPath).min(1).max(500)]),
  }),
  output: actionMessageSchema,
});

export const discardRpc = defineRpc({
  name: "git-workbench.discard",
  input: z.object({
    ...targetScope,
    paths: z.array(relPath).max(500).optional(),
    untracked: z.boolean().optional(),
    items: z
      .array(
        z.object({
          path: relPath,
          untracked: z.boolean(),
        }),
      )
      .min(1)
      .max(500)
      .optional(),
  }),
  output: actionMessageSchema,
});

export const applyHunkRpc = defineRpc({
  name: "git-workbench.apply-hunk",
  input: z.object({
    ...targetScope,
    patch: z.string().min(1).max(512 * 1024),
    mode: z.enum(["stage", "unstage", "revert", "revert-staged"]),
  }),
  output: actionMessageSchema,
});

export const resolveConflictRpc = defineRpc({
  name: "git-workbench.resolve-conflict",
  input: z.object({
    ...targetScope,
    path: relPath,
    strategy: z.enum(["ours", "theirs", "mark-resolved"]),
  }),
  output: actionMessageSchema,
});

export const commitRpc = defineRpc({
  name: "git-workbench.commit",
  input: z.object({
    ...targetScope,
    message: z.string().min(1).max(16384),
    amend: z.boolean().optional(),
    stageAll: z.boolean().optional(),
    push: z.boolean().optional(),
    noVerify: z.boolean().optional(),
  }),
  output: commitResultSchema,
});

export const fetchRpc = defineRpc({
  name: "git-workbench.fetch",
  input: z.object({
    ...targetScope,
    remote: refName.optional(),
    prune: z.boolean().optional(),
  }),
  output: actionMessageSchema,
});

export const pullRpc = defineRpc({
  name: "git-workbench.pull",
  input: z.object({
    ...targetScope,
    remote: refName.optional(),
    rebase: z.boolean().optional(),
    noVerify: z.boolean().optional(),
  }),
  output: actionMessageSchema,
});

export const pushRpc = defineRpc({
  name: "git-workbench.push",
  input: z.object({
    ...targetScope,
    remote: refName.optional(),
    branch: refName.optional(),
    setUpstream: z.boolean().optional(),
    forceWithLease: z.boolean().optional(),
    noVerify: z.boolean().optional(),
  }),
  output: actionMessageSchema,
});

export const checkoutRpc = defineRpc({
  name: "git-workbench.checkout",
  input: z.object({
    ...targetScope,
    ref: refName,
    createBranch: refName.optional(),
    trackRemote: z.boolean().optional(),
    noVerify: z.boolean().optional(),
  }),
  output: actionMessageSchema,
});

export const createBranchRpc = defineRpc({
  name: "git-workbench.create-branch",
  input: z.object({
    ...targetScope,
    name: refName,
    startPoint: refName.optional(),
    checkout: z.boolean().optional(),
    noVerify: z.boolean().optional(),
  }),
  output: actionMessageSchema,
});

export const deleteBranchRpc = defineRpc({
  name: "git-workbench.delete-branch",
  input: z.object({
    ...targetScope,
    name: refName,
    force: z.boolean().optional(),
  }),
  output: actionMessageSchema,
});

export const renameBranchRpc = defineRpc({
  name: "git-workbench.rename-branch",
  input: z.object({
    ...targetScope,
    oldName: refName,
    newName: refName,
  }),
  output: actionMessageSchema,
});

export const mergeRpc = defineRpc({
  name: "git-workbench.merge",
  input: z.object({
    ...targetScope,
    sourceRef: refName.optional(),
    noFastForward: z.boolean().optional(),
    noVerify: z.boolean().optional(),
    action: z.enum(["start", "continue", "abort"]).optional(),
  }),
  output: actionMessageSchema,
});

export const rebaseRpc = defineRpc({
  name: "git-workbench.rebase",
  input: z.object({
    ...targetScope,
    ontoRef: refName.optional(),
    noVerify: z.boolean().optional(),
    action: z.enum(["start", "continue", "abort", "skip"]).optional(),
  }),
  output: actionMessageSchema,
});

export const cherryPickRpc = defineRpc({
  name: "git-workbench.cherry-pick",
  input: z.object({
    ...targetScope,
    hash: refName.optional(),
    noVerify: z.boolean().optional(),
    action: z.enum(["start", "continue", "abort"]).optional(),
  }),
  output: actionMessageSchema,
});

export const revertCommitRpc = defineRpc({
  name: "git-workbench.revert-commit",
  input: z.object({
    ...targetScope,
    hash: refName.optional(),
    noVerify: z.boolean().optional(),
    action: z.enum(["start", "continue", "abort"]).optional(),
  }),
  output: actionMessageSchema,
});

export const resetRpc = defineRpc({
  name: "git-workbench.reset",
  input: z.object({
    ...targetScope,
    ref: refName,
    mode: z.enum(["soft", "mixed", "hard"]),
  }),
  output: actionMessageSchema,
});

export const stashSaveRpc = defineRpc({
  name: "git-workbench.stash-save",
  input: z.object({
    ...targetScope,
    message: z.string().max(512).optional(),
    includeUntracked: z.boolean().optional(),
  }),
  output: actionMessageSchema,
});

export const stashActionRpc = defineRpc({
  name: "git-workbench.stash-action",
  input: z.object({
    ...targetScope,
    ref: refName,
    action: z.enum(["apply", "pop", "drop"]),
  }),
  output: actionMessageSchema,
});

// Git Console (Command history & output)
export const consoleLogRpc = defineRpc({
  name: "git-workbench.console-log",
  input: z.object({ ...targetScope }),
  output: consoleLogResultSchema,
});

export const consoleClearRpc = defineRpc({
  name: "git-workbench.console-clear",
  input: z.object({ ...targetScope }),
  output: actionMessageSchema,
});

// Real-time repository change subscription
export const watchRepoSub = defineSubscription({
  name: "git-workbench.watch-repo",
  input: z.object({ ...targetScope }),
  event: repoWatchEventSchema,
});
