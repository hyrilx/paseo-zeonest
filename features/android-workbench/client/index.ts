import { createElement } from "react";
import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { AndroidWorkbenchScreen } from "./screen";
import { ANDROID_WORKBENCH_SETTINGS_ID } from "./settings";

export const ANDROID_WORKBENCH_SCREEN_ID = "android-workbench-screen";
export const ANDROID_WORKBENCH_SIDEBAR_ID = "android-workbench-sidebar";
export const ANDROID_WORKBENCH_TITLE = "工作台：Android";

function AndroidSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return createElement(SidebarRow, {
    icon: "Smartphone",
    label: ANDROID_WORKBENCH_TITLE,
    active: currentScreen?.screenId === ANDROID_WORKBENCH_SCREEN_ID,
    onPress: () => openScreen({ screenId: ANDROID_WORKBENCH_SCREEN_ID }),
  });
}

export default function contributeClient(client: PluginClientContext) {
  let stopped = false;
  const cleanups: Array<() => void | Promise<void>> = [];
  const track = (cleanup: (() => void | Promise<void>) | void) => {
    if (typeof cleanup === "function") cleanups.push(cleanup);
  };

  try {
    const ScreenComponent = (props: PluginScreenProps) =>
      createElement(AndroidWorkbenchScreen, {
        ...props,
        onOpenSettings: () => client.openSettings(ANDROID_WORKBENCH_SETTINGS_ID),
      });

    track(
      client.addScreen({
        id: ANDROID_WORKBENCH_SCREEN_ID,
        title: ANDROID_WORKBENCH_TITLE,
        Component: ScreenComponent,
      }),
    );

    track(
      client.addSidebarHeaderItem({
        id: ANDROID_WORKBENCH_SIDEBAR_ID,
        title: ANDROID_WORKBENCH_TITLE,
        Component: AndroidSidebarItem,
      }),
    );

    track(
      client.addCommandCenterItem({
        id: "android-workbench-open",
        title: ANDROID_WORKBENCH_TITLE,
        icon: "Smartphone",
        keywords: ["android", "development", "adb", "logcat", "scrcpy", "emulator", "安卓", "工作台", "日志", "投屏", "文件"],
        context: "global",
        onSelect({ openScreen }) {
          if (stopped) return;
          openScreen({ screenId: ANDROID_WORKBENCH_SCREEN_ID });
        },
      }),
    );
  } catch (error) {
    stopped = true;
    for (const cleanup of [...cleanups].reverse()) {
      try {
        void cleanup();
      } catch {
        // ignore rollback error
      }
    }
    throw error;
  }

  return () => {
    if (stopped) return;
    stopped = true;
    let firstError: unknown;
    for (const cleanup of [...cleanups].reverse()) {
      try {
        void cleanup();
      } catch (error) {
        firstError ??= error;
      }
    }
    if (firstError) throw firstError;
  };
}
