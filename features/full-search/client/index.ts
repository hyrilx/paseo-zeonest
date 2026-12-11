import { createElement } from "react";
import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { FullSearchScreen } from "./search-screen";
import { createSearchSessionStore } from "./session-store";

export const FULL_SEARCH_SCREEN_ID = "full-search-screen";
export const FULL_SEARCH_SIDEBAR_ID = "full-search-sidebar";
export const FULL_SEARCH_SETTINGS_ID = "full-search-settings";
export const FULL_SEARCH_OPEN_ACTION_ID = "full-search.open";
export const FULL_SEARCH_KEYBINDING = "Mod+Shift+F";

function SidebarEntry({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const active = currentScreen?.screenId === FULL_SEARCH_SCREEN_ID;
  return createElement(SidebarRow, {
    icon: "Search",
    label: "完整搜索",
    active,
    onPress: () => {
      openScreen({ screenId: FULL_SEARCH_SCREEN_ID });
    },
  });
}

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];
  const sessionStore = createSearchSessionStore();
  let stopped = false;

  const track = (remove: () => void) => {
    cleanups.push(remove);
  };

  try {
    const ScreenComponent = (props: PluginScreenProps) =>
      createElement(FullSearchScreen, {
        ...props,
        sessionStore,
        onOpenSettings: () => client.openSettings(FULL_SEARCH_SETTINGS_ID),
      });

    track(
      client.addScreen({
        id: FULL_SEARCH_SCREEN_ID,
        title: "完整搜索",
        Component: ScreenComponent,
      }),
    );

    track(
      client.addSidebarHeaderItem({
        id: FULL_SEARCH_SIDEBAR_ID,
        title: "完整搜索",
        Component: SidebarEntry,
      }),
    );

    if (client.addAction) {
      track(
        client.addAction({
          id: FULL_SEARCH_OPEN_ACTION_ID,
          title: "完整搜索：搜索全部对话",
          icon: "Search",
          context: "global",
          run({ openScreen }) {
            openScreen({ screenId: FULL_SEARCH_SCREEN_ID });
          },
        }),
      );
      if (client.addKeybinding) {
        track(
          client.addKeybinding({
            action: FULL_SEARCH_OPEN_ACTION_ID,
            combo: FULL_SEARCH_KEYBINDING,
          }),
        );
      }
      track(
        client.addCommandCenterItem({
          id: "full-search-command-open",
          action: FULL_SEARCH_OPEN_ACTION_ID,
          keywords: ["search", "find", "完整搜索", "全局搜索", "归档", "query"],
        }),
      );
    } else {
      track(
        client.addCommandCenterItem({
          id: "full-search-command-open",
          title: "完整搜索：搜索全部对话",
          icon: "Search",
          context: "global",
          keywords: ["search", "find", "完整搜索", "全局搜索", "归档", "query"],
          onSelect({ openScreen }) {
            openScreen({ screenId: FULL_SEARCH_SCREEN_ID });
          },
        }),
      );
    }

    track(
      client.addCommandCenterItem({
        id: "full-search-command-settings",
        title: "完整搜索：偏好与索引设置",
        icon: "Settings",
        context: "global",
        keywords: ["search", "settings", "完整搜索", "索引设置"],
        onSelect({ openSettings }) {
          openSettings(FULL_SEARCH_SETTINGS_ID);
        },
      }),
    );
  } catch (error) {
    stopped = true;
    for (const cleanup of [...cleanups].reverse()) {
      try {
        cleanup();
      } catch {
        // Ignore rollback cleanup errors
      }
    }
    throw error;
  }

  return () => {
    if (stopped) return;
    stopped = true;
    sessionStore.clear();
    for (const cleanup of [...cleanups].reverse()) {
      try {
        cleanup();
      } catch {
        // Continue remaining cleanups
      }
    }
  };
}
