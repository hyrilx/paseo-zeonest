import { createElement, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  useWorkspace,
  type PluginClientContext,
  type PluginSidebarItemProps,
  type PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { notificationData } from "../shared/contracts";
import { BuildPanel, buildPanelParams } from "./panel.tsx";
import { BuildScreen } from "./screen.tsx";
import { clearWorkbenchSessions } from "./session-store";
import {
  createBuildStatusStore,
  resolveGlobalSidebarBadge,
  resolveScopeBadge,
  type BuildStatusStore,
} from "./status-store";

export const BUILD_WORKBENCH_SCREEN_ID = "build-workbench-screen";
export const BUILD_WORKBENCH_SIDEBAR_ID = "build-workbench-sidebar";
export const BUILD_WORKBENCH_BADGE_ID = "build-workbench-status";

const badgeStyles = StyleSheet.create({
  pill: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  pillText: {
    fontSize: 10,
    fontWeight: "700",
    lineHeight: 12,
  },
});

function createSidebarItem(statusStore: BuildStatusStore) {
  return function BuildSidebarItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
    const snapshot = useSyncExternalStore(statusStore.subscribe, statusStore.getSnapshot, statusStore.getSnapshot);
    const indicator = resolveGlobalSidebarBadge(snapshot.scopes, snapshot.ackedByRoot);
    const { colors } = theme;
    const toneColor = indicator
      ? indicator.tone === "danger"
        ? colors.statusDanger
        : indicator.tone === "warning"
          ? colors.statusWarning
          : indicator.tone === "success"
            ? colors.statusSuccess
            : colors.accent
      : undefined;

    const trailing = indicator && toneColor
      ? createElement(
          View,
          {
            accessibilityLabel: indicator.accessibilityLabel,
            style: [badgeStyles.pill, { backgroundColor: toneColor }],
          },
          createElement(
            Text,
            { style: [badgeStyles.pillText, { color: colors.accentForeground }] },
            indicator.text,
          ),
        )
      : undefined;

    return createElement(SidebarRow, {
      icon: "Hammer",
      label: "工作台：构建",
      active: currentScreen?.screenId === BUILD_WORKBENCH_SCREEN_ID,
      trailing,
      onPress: () => openScreen({ screenId: BUILD_WORKBENCH_SCREEN_ID }),
    });
  };
}

function createWorkspaceRowBadge(statusStore: BuildStatusStore) {
  return function BuildWorkspaceRowBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
    const snapshot = useSyncExternalStore(statusStore.subscribe, statusStore.getSnapshot, statusStore.getSnapshot);
    const workspaceDir = useWorkspace(workspaceId, (ws) => ws.directory);
    const entry = statusStore.findScope(workspaceId, workspaceDir ?? undefined);
    const badge = resolveScopeBadge(entry, entry ? snapshot.ackedByRoot.get(entry.root) : undefined);
    if (!badge) return null;
    return createElement(WorkspaceRowBadge, {
      icon: badge.icon,
      label: badge.label,
      tone: badge.tone,
      accessibilityLabel: badge.accessibilityLabel,
    });
  };
}

export default function contribute(client: PluginClientContext) {
  let stopped = false;
  const cleanups: Array<() => void | Promise<void>> = [];
  const track = (cleanup: (() => void | Promise<void>) | void) => {
    if (typeof cleanup === "function") cleanups.push(cleanup);
  };

  const statusStore = createBuildStatusStore(client);
  track(() => {
    statusStore.dispose();
    clearWorkbenchSessions();
  });

  const BuildSidebarItem = createSidebarItem(statusStore);
  const BuildWorkspaceRowBadge = createWorkspaceRowBadge(statusStore);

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
    if (typeof client.addWorkspaceRowBadgeItem === "function") {
      track(client.addWorkspaceRowBadgeItem({
        id: BUILD_WORKBENCH_BADGE_ID,
        title: "工作台：构建状态",
        icon: "Hammer",
        Component: BuildWorkspaceRowBadge,
      }));
    }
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
