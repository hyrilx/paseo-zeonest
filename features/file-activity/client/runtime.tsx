import type {
  PluginAgentPanelProps,
  PluginClientContext,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { FileActivityPanel, type Observe } from "./panel";
import { observeTimeline } from "./timeline";
import { WorkspaceFileActivityPanel } from "./workspace";

export const FILE_ACTIVITY_CURRENT_ACTION_ID = "files.activity";
export const FILE_ACTIVITY_CURRENT_KEYBINDING = "Mod+Alt+F";

export function registerFileActivity(client: PluginClientContext) {
  let stopped = false;
  let stopping: Promise<void> | undefined;
  const observers = new Set<ReturnType<typeof observeTimeline>>();
  const removals: (() => unknown)[] = [];

  const observe: Observe = (agent, limit, source) => {
    if (stopped) return null;
    const observer = observeTimeline(agent, limit, source);
    const tracked = {
      retry: observer.retry,
      async stop() {
        try {
          await observer.stop();
        } finally {
          observers.delete(tracked);
        }
      },
    };
    observers.add(tracked);
    return tracked;
  };

  const stop = () =>
    (stopping ??= (async () => {
      stopped = true;
      await Promise.allSettled([
        ...removals.reverse().map((remove) => Promise.resolve().then(remove)),
        ...[...observers].map((observer) => observer.stop()),
      ]);
      observers.clear();
    })());

  const AgentPanel = (props: PluginAgentPanelProps) => (
    <FileActivityPanel {...props} observe={observe} />
  );
  const WorkspacePanel = (props: PluginWorkspacePanelProps) => (
    <WorkspaceFileActivityPanel {...props} observe={observe} />
  );

  try {
    // Paseo's + menu lists workspace-context panels; supporting both explorer & workspace lets users
    // open in the Explorer by default or drag/split into a wide main pane for large diffs.
    removals.push(
      client.addWorkspacePanel({
        id: "file-activity",
        title: "文件活动",
        icon: "Files",
        locations: ["explorer", "workspace"],
        minWidth: 340,
        Component: WorkspacePanel,
      }),
    );
    removals.push(
      client.addAgentPanel({
        id: "file-activity-agent",
        title: "文件活动",
        icon: "Files",
        locations: ["explorer", "workspace"],
        minWidth: 340,
        Component: AgentPanel,
      }),
    );
    const openCurrentActivity = (context: {
      agent: { id: string };
      workspaceLayout: ReturnType<PluginClientContext["workspaceLayout"]>;
    }) => {
      if (!stopped) {
        context.workspaceLayout.open(
          { panelId: "file-activity-agent", params: { agentId: context.agent.id } },
          { placement: { type: "explorer" } },
        );
      }
    };
    if (typeof client.addAction === "function") {
      removals.push(
        client.addAction({
          id: FILE_ACTIVITY_CURRENT_ACTION_ID,
          title: "查看当前会话文件活动",
          icon: "Files",
          context: "agent",
          run: openCurrentActivity,
        }),
      );
      if (typeof client.addKeybinding === "function") {
        removals.push(
          client.addKeybinding({
            action: FILE_ACTIVITY_CURRENT_ACTION_ID,
            combo: FILE_ACTIVITY_CURRENT_KEYBINDING,
          }),
        );
      }
      removals.push(
        client.addCommandCenterItem({
          id: "file-activity-current",
          action: FILE_ACTIVITY_CURRENT_ACTION_ID,
          keywords: ["文件", "活动", "diff", "files", "activity"],
        }),
      );
    } else {
      removals.push(
        client.addCommandCenterItem({
          id: "file-activity-current",
          title: "查看当前会话文件活动",
          icon: "Files",
          context: "agent",
          keywords: ["文件", "活动", "diff", "files", "activity"],
          onSelect: openCurrentActivity,
        }),
      );
    }
    removals.push(
      client.addCommandCenterItem({
        id: "file-activity-open",
        title: "打开工作区文件活动",
        icon: "Files",
        context: "workspace",
        keywords: ["文件", "活动", "diff", "files", "workspace"],
        onSelect(context) {
          if (!stopped) {
            context.workspaceLayout.open(
              { panelId: "file-activity" },
              { placement: { type: "explorer" } },
            );
          }
        },
      }),
    );
    if (typeof client.addSlashCommand === "function") {
      removals.push(
        client.addSlashCommand({
          name: "file-activity",
          description: "在侧边栏打开当前会话的文件活动与差异",
          argumentHint: "",
          context: "agent",
          onSubmit(context) {
            if (!stopped) {
              context.workspaceLayout.open(
                { panelId: "file-activity-agent", params: { agentId: context.agent.id } },
                { placement: { type: "explorer" } },
              );
            }
          },
        }),
      );
    }
  } catch (error) {
    void stop();
    throw error;
  }

  return stop;
}
