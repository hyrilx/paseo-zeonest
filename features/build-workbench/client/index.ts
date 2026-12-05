import type { PluginClientContext } from "@getpaseo/plugin/client";
import { notificationData } from "../shared/contracts";
import { clearRunFocus, requestRunFocus } from "./focus-store";
import { BuildPanel } from "./panel.tsx";

export default function contribute(client: PluginClientContext) {
  let stopped = false;
  const cleanups: Array<() => void | Promise<void>> = [];
  const track = (cleanup: ReturnType<PluginClientContext["addWorkspacePanel"]>) => {
    if (typeof cleanup === "function") cleanups.push(cleanup);
  };

  try {
    track(client.addWorkspacePanel({
      id: "build-workbench",
      title: "工作台：构建",
      icon: "Hammer",
      locations: ["workspace"],
      Component: BuildPanel,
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
    track(client.onNotificationOpen(({ event, navigation }) => {
      if (stopped) return;
      const parsed = notificationData.safeParse(event.data);
      if (!parsed.success) return;
      const { workspaceId, runId } = parsed.data;
      requestRunFocus(workspaceId, runId);
      try {
        client.workspaceLayout(workspaceId).open({ panelId: "build-workbench" }, { intent: "reveal" });
      } catch {
        // Still attempt workspace navigation even when the workspace layout handle is unavailable.
      }
      navigation.openWorkspace({ workspaceId });
    }));
  } catch (error) {
    stopped = true;
    clearRunFocus();
    for (const cleanup of cleanups.reverse()) {
      try { void cleanup(); } catch {}
    }
    throw error;
  }

  return () => {
    if (stopped) return;
    stopped = true;
    clearRunFocus();
    let firstError: unknown;
    for (const cleanup of cleanups.reverse()) {
      try { void cleanup(); }
      catch (error) { firstError ??= error; }
    }
    if (firstError) throw firstError;
  };
}
