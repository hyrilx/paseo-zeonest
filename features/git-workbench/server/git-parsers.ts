import type { BranchInfo, CommitItem, CommitRef, FileChange, FileStatusKind, StashItem } from "../shared/contracts";

export interface ParsedStatus {
  branch?: string;
  headOid?: string;
  detached: boolean;
  unborn: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  staged: FileChange[];
  unstaged: FileChange[];
  untracked: FileChange[];
  conflicted: FileChange[];
}

export interface NumstatEntry {
  additions?: number;
  deletions?: number;
  binary: boolean;
}

function mapPorcelainCode(ch: string): FileStatusKind {
  switch (ch) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "T":
      return "typechange";
    case "U":
      return "conflicted";
    case "?":
      return "untracked";
    default:
      return "modified";
  }
}

export function parseStatusPorcelainV2(stdout: string): ParsedStatus {
  const result: ParsedStatus = {
    detached: false,
    unborn: false,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    untracked: [],
    conflicted: [],
  };
  if (!stdout) return result;

  const tokens = stdout.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const entry = tokens[i++];
    if (!entry) continue;

    if (entry.startsWith("# ")) {
      const rest = entry.slice(2);
      if (rest.startsWith("branch.oid ")) {
        const oid = rest.slice("branch.oid ".length).trim();
        if (oid === "(initial)") {
          result.unborn = true;
        } else {
          result.headOid = oid;
        }
      } else if (rest.startsWith("branch.head ")) {
        const head = rest.slice("branch.head ".length).trim();
        if (head === "(detached)") {
          result.detached = true;
        } else {
          result.branch = head;
        }
      } else if (rest.startsWith("branch.upstream ")) {
        result.upstream = rest.slice("branch.upstream ".length).trim();
      } else if (rest.startsWith("branch.ab ")) {
        const match = /\+(\d+)\s+-(\d+)/u.exec(rest);
        if (match) {
          result.ahead = Number.parseInt(match[1]!, 10);
          result.behind = Number.parseInt(match[2]!, 10);
        }
      }
      continue;
    }

    // Ordinary changed entry: 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
    if (entry.startsWith("1 ")) {
      const xy = entry.slice(2, 4);
      const spaceIdx = nthSpaceIndex(entry, 8);
      if (spaceIdx === -1) continue;
      const path = entry.slice(spaceIdx + 1);
      const x = xy[0] ?? ".";
      const y = xy[1] ?? ".";
      if (x !== ".") {
        result.staged.push({ path, status: mapPorcelainCode(x), code: x });
      }
      if (y !== ".") {
        result.unstaged.push({ path, status: mapPorcelainCode(y), code: y });
      }
      continue;
    }

    // Renamed or copied entry: 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
    if (entry.startsWith("2 ")) {
      const xy = entry.slice(2, 4);
      const spaceIdx = nthSpaceIndex(entry, 9);
      const origPath = tokens[i++];
      if (spaceIdx === -1) continue;
      const path = entry.slice(spaceIdx + 1);
      const x = xy[0] ?? ".";
      const y = xy[1] ?? ".";
      if (x !== ".") {
        result.staged.push({ path, oldPath: origPath, status: mapPorcelainCode(x), code: x });
      }
      if (y !== ".") {
        result.unstaged.push({ path, oldPath: origPath, status: mapPorcelainCode(y), code: y });
      }
      continue;
    }

    // Unmerged entry: u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
    if (entry.startsWith("u ")) {
      const xy = entry.slice(2, 4);
      const spaceIdx = nthSpaceIndex(entry, 10);
      if (spaceIdx === -1) continue;
      const path = entry.slice(spaceIdx + 1);
      result.conflicted.push({ path, status: "conflicted", code: xy });
      continue;
    }

    // Untracked entry: ? <path>
    if (entry.startsWith("? ")) {
      const path = entry.slice(2);
      result.untracked.push({ path, status: "untracked", code: "?" });
    }
  }

  return result;
}

function nthSpaceIndex(str: string, n: number): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === " ") {
      count++;
      if (count === n) return i;
    }
  }
  return -1;
}

export function parseNumstatZ(stdout: string): Map<string, NumstatEntry> {
  const map = new Map<string, NumstatEntry>();
  if (!stdout) return map;
  const parts = stdout.split("\0");
  let i = 0;
  while (i < parts.length) {
    const token = parts[i++];
    if (!token) continue;
    const tab1 = token.indexOf("\t");
    if (tab1 === -1) continue;
    const tab2 = token.indexOf("\t", tab1 + 1);
    if (tab2 === -1) continue;
    const addStr = token.slice(0, tab1);
    const delStr = token.slice(tab1 + 1, tab2);
    let path = token.slice(tab2 + 1);
    // For renames in `git diff --numstat -z`, path is empty and followed by two NUL-separated tokens: oldPath, newPath
    if (path === "") {
      const _oldPath = parts[i++];
      const newPath = parts[i++];
      if (!newPath) continue;
      path = newPath;
    }
    if (addStr === "-" || delStr === "-") {
      map.set(path, { binary: true });
    } else {
      map.set(path, {
        binary: false,
        additions: Number.parseInt(addStr, 10) || 0,
        deletions: Number.parseInt(delStr, 10) || 0,
      });
    }
  }
  return map;
}

export function parseNameStatusZ(stdout: string): FileChange[] {
  const files: FileChange[] = [];
  if (!stdout) return files;
  const parts = stdout.split("\0");
  let i = 0;
  while (i < parts.length) {
    const statusToken = parts[i++];
    if (!statusToken) continue;
    const code = statusToken[0] ?? "M";
    if (code === "R" || code === "C") {
      const oldPath = parts[i++];
      const newPath = parts[i++];
      if (!newPath) continue;
      files.push({
        path: newPath,
        oldPath,
        status: mapPorcelainCode(code),
        code,
      });
    } else {
      const path = parts[i++];
      if (!path) continue;
      files.push({
        path,
        status: mapPorcelainCode(code),
        code,
      });
    }
  }
  return files;
}

export function parseDecorations(raw: string): CommitRef[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const refs: CommitRef[] = [];
  for (const part of trimmed.split(",")) {
    const item = part.trim();
    if (!item) continue;
    if (item.startsWith("HEAD -> ")) {
      const rawName = item.slice("HEAD -> ".length).trim();
      const name = rawName.startsWith("refs/heads/") ? rawName.slice("refs/heads/".length) : rawName;
      refs.push({ name, kind: "head" });
    } else if (item === "HEAD") {
      refs.push({ name: "HEAD", kind: "head" });
    } else if (item.startsWith("tag: ")) {
      const rawTag = item.slice("tag: ".length).trim();
      const tagName = rawTag.startsWith("refs/tags/") ? rawTag.slice("refs/tags/".length) : rawTag;
      refs.push({ name: tagName, kind: "tag" });
    } else if (item.startsWith("refs/remotes/")) {
      const name = item.slice("refs/remotes/".length);
      if (!name.endsWith("/HEAD")) refs.push({ name, kind: "remote" });
    } else if (item.startsWith("refs/heads/")) {
      refs.push({ name: item.slice("refs/heads/".length), kind: "local" });
    } else if (item.includes("/") && !item.includes(" ")) {
      if (!item.endsWith("/HEAD")) refs.push({ name: item, kind: "remote" });
    } else {
      refs.push({ name: item, kind: "local" });
    }
  }
  return refs;
}

export const LOG_FIELD_SEP = "\x1f";
export const LOG_FORMAT = [
  "%H",
  "%h",
  "%P",
  "%an",
  "%ae",
  "%at",
  "%D",
  "%s",
  "%b",
].join(LOG_FIELD_SEP);

export function parseLogZ(stdout: string): CommitItem[] {
  if (!stdout) return [];
  const commits: CommitItem[] = [];
  const records = stdout.split("\0");
  for (const raw of records) {
    if (!raw.trim()) continue;
    const fields = raw.split(LOG_FIELD_SEP);
    if (fields.length < 8) continue;
    const hash = fields[0]!.trim();
    if (!hash) continue;
    const shortHash = fields[1]!.trim();
    const parents = fields[2]!.trim() ? fields[2]!.trim().split(" ").filter(Boolean) : [];
    const authorName = fields[3] ?? "";
    const authorEmail = fields[4] ?? "";
    const authorDate = (Number.parseInt(fields[5] ?? "0", 10) || 0) * 1000;
    const refs = parseDecorations(fields[6] ?? "");
    const subject = fields[7] ?? "";
    const body = (fields.slice(8).join(LOG_FIELD_SEP) ?? "").trim();
    commits.push({
      hash,
      shortHash,
      parents,
      authorName,
      authorEmail,
      authorDate,
      subject,
      body,
      refs,
    });
  }
  return commits;
}

export const REF_FIELD_SEP = "\x1f";
export const REF_RECORD_SEP = "\x1e";
export const REF_FORMAT = [
  "%(refname)",
  "%(refname:short)",
  "%(HEAD)",
  "%(objectname)",
  "%(objectname:short)",
  "%(upstream:short)",
  "%(upstream:track)",
  "%(committerdate:unix)",
  "%(subject)",
].join(REF_FIELD_SEP) + REF_RECORD_SEP;

/**
 * Fast ref format that omits `%(upstream:track)` to avoid expensive per-branch
 * rev-list graph walks across hundreds/thousands of refs in large repositories.
 */
export const REF_FORMAT_FAST = [
  "%(refname)",
  "%(refname:short)",
  "%(HEAD)",
  "%(objectname)",
  "%(objectname:short)",
  "%(upstream:short)",
  "",
  "%(committerdate:unix)",
  "%(subject)",
].join(REF_FIELD_SEP) + REF_RECORD_SEP;

export const REF_TRACK_FORMAT = ["%(refname)", "%(upstream:track)"].join(REF_FIELD_SEP) + REF_RECORD_SEP;

export function parseUpstreamTrackMap(stdout: string): Map<string, { ahead?: number; behind?: number }> {
  const map = new Map<string, { ahead?: number; behind?: number }>();
  if (!stdout) return map;
  for (const record of stdout.split(REF_RECORD_SEP)) {
    const trimmed = record.replace(/^\r?\n/u, "");
    if (!trimmed) continue;
    const sepIdx = trimmed.indexOf(REF_FIELD_SEP);
    if (sepIdx === -1) continue;
    const fullName = trimmed.slice(0, sepIdx);
    const track = trimmed.slice(sepIdx + 1);
    if (!fullName || !track) continue;
    const aheadMatch = /ahead (\d+)/u.exec(track);
    const behindMatch = /behind (\d+)/u.exec(track);
    const ahead = aheadMatch ? Number.parseInt(aheadMatch[1]!, 10) : undefined;
    const behind = behindMatch ? Number.parseInt(behindMatch[1]!, 10) : undefined;
    if (ahead !== undefined || behind !== undefined) {
      map.set(fullName, { ahead, behind });
    }
  }
  return map;
}

export function parseForEachRef(stdout: string): {
  local: BranchInfo[];
  remote: BranchInfo[];
  tags: BranchInfo[];
} {
  const local: BranchInfo[] = [];
  const remote: BranchInfo[] = [];
  const tags: BranchInfo[] = [];
  if (!stdout) return { local, remote, tags };

  for (const record of stdout.split(REF_RECORD_SEP)) {
    const trimmed = record.replace(/^\r?\n/u, "");
    if (!trimmed) continue;
    const fields = trimmed.split(REF_FIELD_SEP);
    if (fields.length < 9) continue;
    const fullName = fields[0]!;
    const name = fields[1]!;
    const current = fields[2] === "*";
    const oid = fields[3]!;
    const shortOid = fields[4]!;
    const upstream = fields[5] || undefined;
    const track = fields[6] || "";
    const authorDate = (Number.parseInt(fields[7] ?? "0", 10) || 0) * 1000;
    const subject = fields[8] ?? "";

    let ahead: number | undefined;
    let behind: number | undefined;
    const aheadMatch = /ahead (\d+)/u.exec(track);
    const behindMatch = /behind (\d+)/u.exec(track);
    if (aheadMatch) ahead = Number.parseInt(aheadMatch[1]!, 10);
    if (behindMatch) behind = Number.parseInt(behindMatch[1]!, 10);

    if (fullName.startsWith("refs/heads/")) {
      local.push({
        name,
        fullName,
        kind: "local",
        current,
        oid,
        shortOid,
        upstream,
        ahead,
        behind,
        subject,
        authorDate,
      });
    } else if (fullName.startsWith("refs/remotes/")) {
      if (fullName.endsWith("/HEAD") || name.endsWith("/HEAD")) continue;
      const slash = name.indexOf("/");
      const remoteName = slash > 0 ? name.slice(0, slash) : undefined;
      remote.push({
        name,
        fullName,
        kind: "remote",
        remote: remoteName,
        current: false,
        oid,
        shortOid,
        subject,
        authorDate,
      });
    } else if (fullName.startsWith("refs/tags/")) {
      tags.push({
        name,
        fullName,
        kind: "tag",
        current: false,
        oid,
        shortOid,
        subject,
        authorDate,
      });
    }
  }

  // Sort current branch first, then most recently updated
  local.sort((a, b) => (a.current === b.current ? b.authorDate - a.authorDate : a.current ? -1 : 1));
  remote.sort((a, b) => b.authorDate - a.authorDate);
  tags.sort((a, b) => b.authorDate - a.authorDate);

  return { local, remote, tags };
}

export const STASH_FORMAT = ["%gd", "%H", "%h", "%ct", "%gs"].join(LOG_FIELD_SEP);

export function parseStashList(stdout: string): StashItem[] {
  if (!stdout.trim()) return [];
  const items: StashItem[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const fields = line.split(LOG_FIELD_SEP);
    if (fields.length < 5) continue;
    const ref = fields[0]!.trim();
    const idxMatch = /stash@\{(\d+)\}/u.exec(ref);
    const index = idxMatch ? Number.parseInt(idxMatch[1]!, 10) : items.length;
    const hash = fields[1]!.trim();
    const shortHash = fields[2]!.trim();
    const date = (Number.parseInt(fields[3] ?? "0", 10) || 0) * 1000;
    const rawMsg = fields.slice(4).join(LOG_FIELD_SEP).trim();
    // Typical git stash subject: "WIP on main: abc1234 msg" or "On main: custom msg"
    const branchMatch = /^(?:WIP on|On)\s+([^:]+):\s*(.*)$/u.exec(rawMsg);
    const branch = branchMatch?.[1]?.trim() ?? "";
    const message = branchMatch?.[2]?.trim() || rawMsg;
    items.push({ ref, index, hash, shortHash, branch, message, date });
  }
  return items;
}
