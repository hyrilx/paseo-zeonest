import { createElement } from "react";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { GitPanel, gitPanelParams } from "./panel.tsx";
import { GitScreen } from "./screen.tsx";

export const GIT_WORKBENCH_SCREEN_ID = "git-workbench-screen";
export const GIT_WORKBENCH_SIDEBAR_ID = "git-workbench-sidebar";

function GitSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return createElement(SidebarRow, {
    icon: "GitBranch",
    label: "工作台：Git",
    active: currentScreen?.screenId === GIT_WORKBENCH_SCREEN_ID,
    onPress: () => openScreen({ screenId: GIT_WORKBENCH_SCREEN_ID }),
  });
}

export default function contribute(client: PluginClientContext) {
  let stopped = false;
  const cleanups: Array<() => void | Promise<void>> = [];
  const track = (cleanup: (() => void | Promise<void>) | void) => {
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
      client.addScreen({
        id: GIT_WORKBENCH_SCREEN_ID,
        title: "工作台：Git",
        Component: GitScreen,
      }),
    );
    track(
      client.addSidebarHeaderItem({
        id: GIT_WORKBENCH_SIDEBAR_ID,
        title: "工作台：Git",
        Component: GitSidebarItem,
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
    track(
      client.addCommandCenterItem({
        id: "git-workbench-open-screen",
        title: "工作台：Git（独立页面）",
        icon: "GitBranch",
        keywords: ["git", "diff", "commit", "branch", "stash", "提交", "分支", "差异", "目录", "侧边栏"],
        context: "global",
        onSelect({ openScreen }) {
          openScreen({ screenId: GIT_WORKBENCH_SCREEN_ID });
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
