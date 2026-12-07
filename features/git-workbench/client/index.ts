import type { PluginClientContext } from "@getpaseo/plugin/client";
import { GitPanel, gitPanelParams } from "./panel.tsx";

export default function contribute(client: PluginClientContext) {
  let stopped = false;
  const cleanups: Array<() => void | Promise<void>> = [];
  const track = (cleanup: ReturnType<PluginClientContext["addWorkspacePanel"]>) => {
    if (typeof cleanup === "function") cleanups.push(cleanup);
  };

  try {
    track(
      client.addWorkspacePanel({
        id: "git-workbench",
        title: "工作台：Git",
        icon: "GitBranch",
        locations: ["workspace"],
        params: gitPanelParams,
        Component: GitPanel,
      }),
    );
    track(
      client.addCommandCenterItem({
        id: "git-workbench-open",
        title: "工作台：Git",
        icon: "GitBranch",
        keywords: ["git", "diff", "commit", "branch", "stash", "merge", "pull", "push", "提交", "分支", "差异", "拉取", "推送", "暂存"],
        context: "workspace",
        onSelect({ workspaceLayout }) {
          workspaceLayout.open({ panelId: "git-workbench" }, { intent: "reveal" });
        },
      }),
    );
    if (typeof client.addAction === "function") {
      track(
        client.addAction({
          id: "git-workbench-refresh",
          title: "工作台：Git · 刷新仓库状态",
          icon: "RefreshCw",
          context: "workspace",
        }),
      );
    }
  } catch (error) {
    stopped = true;
    for (const cleanup of cleanups.reverse()) {
      try { void cleanup(); } catch {}
    }
    throw error;
  }

  return () => {
    if (stopped) return;
    stopped = true;
    let firstError: unknown;
    for (const cleanup of cleanups.reverse()) {
      try { void cleanup(); } catch (error) { firstError ??= error; }
    }
    if (firstError) throw firstError;
  };
}
