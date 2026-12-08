import { createElement } from "react";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { notificationData } from "../shared/contracts";
import { BuildPanel, buildPanelParams } from "./panel.tsx";
import { BuildScreen } from "./screen.tsx";

export const BUILD_WORKBENCH_SCREEN_ID = "build-workbench-screen";
export const BUILD_WORKBENCH_SIDEBAR_ID = "build-workbench-sidebar";

function BuildSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return createElement(SidebarRow, {
    icon: "Hammer",
    label: "工作台：构建",
    active: currentScreen?.screenId === BUILD_WORKBENCH_SCREEN_ID,
    onPress: () => openScreen({ screenId: BUILD_WORKBENCH_SCREEN_ID }),
  });
}

export default function contribute(client: PluginClientContext) {
  let stopped = false;
  const cleanups: Array<() => void | Promise<void>> = [];
  const track = (cleanup: (() => void | Promise<void>) | void) => {
    if (typeof cleanup === "function") cleanups.push(cleanup);
  };

  try {
    track(client.addWorkspacePanel({
      id: "build-workbench",
      title: "工作台：构建",
      icon: "Hammer",
      locations: ["workspace"],
      params: buildPanelParams,
      Component: BuildPanel,
    }));
    track(client.addScreen({
      id: BUILD_WORKBENCH_SCREEN_ID,
      title: "工作台：构建",
      Component: BuildScreen,
    }));
    track(client.addSidebarHeaderItem({
      id: BUILD_WORKBENCH_SIDEBAR_ID,
      title: "工作台：构建",
      Component: BuildSidebarItem,
    }));
    track(client.addCommandCenterItem({
      id: "build-workbench-open",
      title: "工作台：构建",
      icon: "Hammer",
      keywords: ["build", "android", "gradle", "cargo", "cmake", "apk", "构建", "编译"],
      context: "workspace",
      onSelect({ workspaceLayout }) {
        workspaceLayout.open({ panelId: "build-workbench" }, { intent: "reveal" });
      },
    }));
    track(client.addCommandCenterItem({
      id: "build-workbench-open-screen",
      title: "工作台：构建（独立页面）",
      icon: "Hammer",
      keywords: ["build", "android", "gradle", "cargo", "cmake", "apk", "构建", "编译", "目录", "侧边栏"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: BUILD_WORKBENCH_SCREEN_ID });
      },
    }));
    track(client.onNotificationOpen(({ event, navigation, openScreen }) => {
      if (stopped) return;
      const parsed = notificationData.safeParse(event.data);
      if (!parsed.success) return;
      const { workspaceId, directory, runId } = parsed.data;
      if (directory) {
        openScreen({ screenId: BUILD_WORKBENCH_SCREEN_ID, params: { directory, runId } });
        return;
      }
      if (!workspaceId) return;
      try {
        client.workspaceLayout(workspaceId).open(
          { panelId: "build-workbench", params: { runId } },
          { intent: "reveal" },
        );
      } catch {
        // Still attempt workspace navigation even when the workspace layout handle is unavailable.
      }
      navigation.openWorkspace({ workspaceId });
    }));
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
      try { void cleanup(); }
      catch (error) { firstError ??= error; }
    }
    if (firstError) throw firstError;
  };
}
