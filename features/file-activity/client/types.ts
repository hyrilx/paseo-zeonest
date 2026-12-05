import type { PluginClientContext } from "@getpaseo/plugin/client";

export type Agent = ReturnType<PluginClientContext["paseo"]["agents"]["ref"]>;
export type TimelineMessage = Parameters<Parameters<Agent["timeline"]["subscribe"]>[0]>[0];
export type TimelineItem = Extract<TimelineMessage["event"], { type: "timeline" }>["item"];
export type ToolItem = Extract<TimelineItem, { type: "tool_call" }>;
export type TimelinePage = Awaited<ReturnType<Agent["timeline"]["refetch"]>>;

export interface RecordEntry {
  item: TimelineItem;
  turnId?: string | null;
  seq: number;
  updatedSeq?: number;
  unsequenced?: boolean;
  timestamp?: string;
}

export type Kind = "create" | "delete" | "edit" | "read";
export type ViewLayout = "timeline" | "files";
export type SortKey = "time" | "kind" | "path";
export type ScopeMode = "latest" | "manual" | "all";

export interface Activity {
  id: string;
  callId: string;
  tool: string;
  path: string;
  movedTo?: string;
  kind: Kind;
  status: ToolItem["status"];
  turnId: string;
  seq: number;
  timestamp?: string;
  content?: string;
  diff?: string;
  isSnippetDiff?: boolean;
  additions?: number;
  deletions?: number;
  lineStart?: number;
  lineEnd?: number;
  range?: string;
  rangeShort?: string;
  searchQuery?: string;
  note?: string;
  errorMessage?: string;
}

export interface Turn {
  id: string;
  number: number;
  title: string;
}

export interface Projection {
  activities: Activity[];
  turns: Turn[];
}

export interface DisplayPath {
  full: string;
  display: string;
  relativePath: string | null;
  inWorkspace: boolean;
  filename: string;
  directory: string;
}

export interface KindCounts {
  create: number;
  delete: number;
  edit: number;
  read: number;
}

export interface FileGroup {
  key: string;
  path: string;
  displayPath: DisplayPath;
  primaryKind: Kind;
  counts: KindCounts;
  activities: Activity[];
  additions: number;
  deletions: number;
  hasIncomplete: boolean;
  hasFailed: boolean;
  hasRunning: boolean;
  firstSeq: number;
  latestSeq: number;
  latestTimestamp?: string;
  lineStart?: number;
  lineEnd?: number;
  movedTo?: string;
}
