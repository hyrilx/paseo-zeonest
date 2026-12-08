export interface TreeFolderNode<T> {
  kind: "folder";
  key: string;
  name: string;
  /** Individual path segments merged into this folder node (length > 1 when compacted). */
  segments: string[];
  depth: number;
  count: number;
  children: Array<TreeNode<T>>;
}

export interface TreeLeafNode<T> {
  kind: "leaf";
  key: string;
  name: string;
  fullPath: string;
  depth: number;
  item: T;
}

export type TreeNode<T> = TreeFolderNode<T> | TreeLeafNode<T>;

export interface BuildTreeOptions {
  /**
   * Collapses single-child folder chains (e.g. `androidHostTest/kotlin/com/escodro/alkaa`)
   * into one compact folder node, matching JetBrains "Compact Middle Packages".
   * Defaults to `true`.
   */
  compactFolders?: boolean;
}

interface MutableFolder<T> {
  key: string;
  name: string;
  folders: Map<string, MutableFolder<T>>;
  leaves: Array<{ name: string; fullPath: string; item: T }>;
}

/**
 * Builds a nested folder/leaf tree from slash-delimited paths (file paths or branch names).
 * Folders are sorted before leaves alphabetically at each depth level.
 * By default, single-child intermediate folders are compacted into one segment chain.
 */
export function buildNestedTree<T>(
  items: readonly T[],
  getPath: (item: T) => string,
  keyPrefix = "",
  options: BuildTreeOptions = {},
): Array<TreeNode<T>> {
  const compactFolders = options.compactFolders !== false;
  const root: MutableFolder<T> = {
    key: keyPrefix,
    name: "",
    folders: new Map(),
    leaves: [],
  };

  for (const item of items) {
    const raw = getPath(item);
    const parts = raw.split("/").filter(Boolean);
    if (parts.length <= 1) {
      root.leaves.push({ name: raw, fullPath: raw, item });
      continue;
    }

    let cursor = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      let child = cursor.folders.get(seg);
      if (!child) {
        const folderPath = parts.slice(0, i + 1).join("/");
        child = {
          key: keyPrefix ? `${keyPrefix}/${folderPath}` : folderPath,
          name: seg,
          folders: new Map(),
          leaves: [],
        };
        cursor.folders.set(seg, child);
      }
      cursor = child;
    }
    cursor.leaves.push({ name: parts[parts.length - 1]!, fullPath: raw, item });
  }

  function finalize(folder: MutableFolder<T>, depth: number): { nodes: Array<TreeNode<T>>; count: number } {
    const nodes: Array<TreeNode<T>> = [];
    let total = 0;

    const sortedFolders = [...folder.folders.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const sub of sortedFolders) {
      let current = sub;
      const segments = [sub.name];
      while (compactFolders && current.leaves.length === 0 && current.folders.size === 1) {
        const next = current.folders.values().next().value;
        if (!next) break;
        current = next;
        segments.push(current.name);
      }

      const built = finalize(current, depth + 1);
      total += built.count;
      nodes.push({
        kind: "folder",
        key: current.key,
        name: segments.join("/"),
        segments,
        depth,
        count: built.count,
        children: built.nodes,
      });
    }

    const sortedLeaves = [...folder.leaves].sort((a, b) => a.name.localeCompare(b.name));
    for (const leaf of sortedLeaves) {
      total += 1;
      nodes.push({
        kind: "leaf",
        key: keyPrefix ? `${keyPrefix}::${leaf.fullPath}` : leaf.fullPath,
        name: leaf.name,
        fullPath: leaf.fullPath,
        depth,
        item: leaf.item,
      });
    }

    return { nodes, count: total };
  }

  return finalize(root, 0).nodes;
}

export function collectTreeLeaves<T>(node: TreeNode<T>): T[] {
  if (node.kind === "leaf") return [node.item];
  const out: T[] = [];
  for (const child of node.children) {
    out.push(...collectTreeLeaves(child));
  }
  return out;
}
