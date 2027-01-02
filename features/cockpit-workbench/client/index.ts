import type { PluginClientContext } from "@getpaseo/plugin/client";
import { snapshotRpc, watchCockpitSub, type CockpitWatchEvent } from "../shared/contracts";
import {
  COCKPIT_BRIEF_KEYBINDING,
  COCKPIT_BRIEF_PANEL_ID,
  COCKPIT_DEFAULT_KEYBINDING,
  COCKPIT_NEXT_URGENT_ACTION_ID,
  COCKPIT_OPEN_BRIEF_ACTION_ID,
  COCKPIT_SETTINGS_ID,
  COCKPIT_SIDEBAR_ITEM_ID,
  COCKPIT_SIDEBAR_VIEW_ID,
  COCKPIT_TOGGLE_SIDEBAR_ACTION_ID,
} from "../shared/settings";
import { getChimeWavBase64 } from "./audio";
import { createCockpitClientStore } from "./cockpit-store";
import { createRosterBus } from "./roster";
import { createCockpitBriefPanel } from "./ui/cockpit-brief-panel";
import { createCockpitSidebarItem } from "./ui/cockpit-sidebar-item";
import { createCockpitSidebarView } from "./ui/cockpit-sidebar-view";

export default function contribute(client: PluginClientContext) {
  let stopped = false;
  const cleanups: Array<() => void | Promise<void>> = [];

  const store = createCockpitClientStore();
  const rosterBus = createRosterBus();

  const handleWatchEvent = (event: CockpitWatchEvent) => {
    if (stopped) return;
    store.applyWatchEvent(event);
    const cue = event.soundCue;
    if (cue && store.markSoundPlayed(cue.seq) && typeof client.playAudio === "function") {
      void client
        .playAudio({
          base64: getChimeWavBase64(cue.kind),
          mimeType: "audio/wav",
        })
        .catch(() => {});
    }
  };

  try {
    // 1. Subscribe once at installation level for live cockpit ledgers & sound cues,
    // with unified generation-guarded exponential-backoff reconnect covering sync throw, ready rejection & onClosed (P1-5)!
    let watchSubStop: (() => void) | null = null;
    let watchSubGen = 0;
    let watchReconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let watchReconnectAttempt = 0;

    const clearWatchReconnect = () => {
      if (watchReconnectTimer) {
        clearTimeout(watchReconnectTimer);
        watchReconnectTimer = null;
      }
    };

    const fetchInitialSnapshot = () => {
      if (stopped || typeof client.rpc !== "function") return;
      void client
        .rpc(snapshotRpc, {})
        .then((snap) => {
          if (!stopped) store.applyWatchEvent(snap);
        })
        .catch(() => {});
    };

    const scheduleWatchReconnect = (gen: number, errorMessage?: string) => {
      if (stopped || gen !== watchSubGen) return;
      if (watchSubStop) {
        const stop = watchSubStop;
        watchSubStop = null;
        try {
          stop();
        } catch {
          // ignore
        }
      }
      if (errorMessage) {
        store.setWatchStatus("error", errorMessage);
      } else if (store.getState().watchStatus !== "error") {
        store.setWatchStatus("error", "实时订阅已断开，正在重连…");
      }
      if (watchReconnectTimer !== null) return;
      const delayMs = Math.min(15_000, 1_000 * 2 ** Math.min(watchReconnectAttempt, 4));
      watchReconnectAttempt += 1;
      watchReconnectTimer = setTimeout(() => {
        watchReconnectTimer = null;
        if (stopped || gen !== watchSubGen) return;
        connectWatch();
        fetchInitialSnapshot();
      }, delayMs);
    };

    const connectWatch = () => {
      if (stopped || typeof client.subscribe !== "function") return;
      clearWatchReconnect();
      const gen = ++watchSubGen;
      if (watchSubStop) {
        try {
          watchSubStop();
        } catch {
          // ignore
        }
        watchSubStop = null;
      }
      // Keep `watchStatus === "error"` while reconnecting after failure so recovery bumps `watchReconnectSeq` (P1-6)!
      if (store.getState().watchStatus !== "error") {
        store.setWatchStatus("connecting");
      }
      try {
        const subHandle = client.subscribe(
          watchCockpitSub,
          {},
          (event) => {
            if (stopped || gen !== watchSubGen) return;
            watchReconnectAttempt = 0;
            handleWatchEvent(event);
          },
          {
            onClosed(info) {
              scheduleWatchReconnect(gen, info.error?.message);
            },
          },
        );
        watchSubStop = () => subHandle();
        const maybeReady =
          typeof subHandle === "function" && "ready" in subHandle
            ? (subHandle as { ready?: Promise<unknown> }).ready
            : undefined;
        if (maybeReady && typeof maybeReady.catch === "function") {
          void maybeReady.catch((err: unknown) => {
            scheduleWatchReconnect(gen, err instanceof Error ? err.message : String(err));
          });
        }
      } catch (err) {
        scheduleWatchReconnect(gen, err instanceof Error ? err.message : String(err));
      }
    };

    connectWatch();
    cleanups.push(() => {
      watchSubGen += 1;
      clearWatchReconnect();
      if (watchSubStop) {
        const stop = watchSubStop;
        watchSubStop = null;
        stop();
      }
    });

    // Best-effort initial snapshot fetch to anchor hostId immediately
    fetchInitialSnapshot();

    // 2. Register Left Native SidebarView ("cockpit-triage") BEFORE reading sidebarView.isActive()
    // so restored active sidebar view after page/plugin reload reads `true` immediately!
    const SidebarView = createCockpitSidebarView({ client, store, rosterBus });
    if (typeof client.addSidebarView === "function") {
      cleanups.push(
        client.addSidebarView({
          id: COCKPIT_SIDEBAR_VIEW_ID,
          title: "工作台：驾驶舱",
          description: "按注意力优先级分诊当前宿主全部本地 Agent",
          Component: SidebarView,
        }),
      );
    }

    // 3. Sync active sidebarView state AFTER registration (with post-commit micro-resync for restored views)
    if (client.sidebarView && typeof client.sidebarView.subscribe === "function") {
      const syncSidebarActive = () => {
        if (!stopped) {
          store.setSidebarViewActive(client.sidebarView.isActive(COCKPIT_SIDEBAR_VIEW_ID));
        }
      };
      syncSidebarActive();
      const postCommitSync = setTimeout(syncSidebarActive, 0);
      cleanups.push(() => clearTimeout(postCommitSync));
      cleanups.push(client.sidebarView.subscribe(syncSidebarActive));
    }

    // 4. Register Right Collapsible Explorer Decision Brief Panel ("cockpit-brief")
    const BriefPanel = createCockpitBriefPanel({ client, store, rosterBus });
    cleanups.push(
      client.addWorkspacePanel({
        id: COCKPIT_BRIEF_PANEL_ID,
        title: "驾驶舱简报",
        icon: "Radar",
        locations: ["explorer", "workspace"],
        minWidth: 320,
        Component: BriefPanel,
      }),
    );

    // 5. Register Sidebar Header Entry (collapsed in Zeonest drawer, pinnable)
    const SidebarItem = createCockpitSidebarItem({ client, store, rosterBus });
    cleanups.push(
      client.addSidebarHeaderItem({
        id: COCKPIT_SIDEBAR_ITEM_ID,
        title: "工作台：驾驶舱",
        Component: SidebarItem,
      }),
    );

    // 6. Native Actions, Keybindings & Command Center
    const toggleSidebar = async () => {
      if (stopped || !client.sidebarView) return;
      await client.sidebarView.toggle(COCKPIT_SIDEBAR_VIEW_ID);
    };

    const jumpNextUrgent = async () => {
      if (stopped) return;
      // Record intent rather than pre-computing target ID before SidebarView observes real `active.agent`,
      // roster and preferences (R2-P1-7)!
      store.requestNextUrgent();
      if (client.sidebarView && !client.sidebarView.isActive(COCKPIT_SIDEBAR_VIEW_ID)) {
        await client.sidebarView.select(COCKPIT_SIDEBAR_VIEW_ID);
      }
    };

    const openBrief = (context: {
      workspaceLayout: ReturnType<PluginClientContext["workspaceLayout"]>;
    }) => {
      if (stopped) return;
      context.workspaceLayout.open(
        { panelId: COCKPIT_BRIEF_PANEL_ID },
        { placement: { type: "explorer" }, intent: "reveal" },
      );
    };

    if (typeof client.addAction === "function") {
      cleanups.push(
        client.addAction({
          id: COCKPIT_TOGGLE_SIDEBAR_ACTION_ID,
          title: "工作台：驾驶舱 — 切换左侧分诊视图",
          icon: "Radar",
          context: "global",
          run: toggleSidebar,
        }),
      );
      cleanups.push(
        client.addAction({
          id: COCKPIT_NEXT_URGENT_ACTION_ID,
          title: "工作台：驾驶舱 — 跳至下一条待处理",
          icon: "ShieldAlert",
          context: "global",
          run: jumpNextUrgent,
        }),
      );
      cleanups.push(
        client.addAction({
          id: COCKPIT_OPEN_BRIEF_ACTION_ID,
          title: "工作台：驾驶舱 — 打开右侧决策简报",
          icon: "PanelRightOpen",
          context: "workspace",
          run: openBrief,
        }),
      );

      if (typeof client.addKeybinding === "function") {
        cleanups.push(
          client.addKeybinding({
            action: COCKPIT_TOGGLE_SIDEBAR_ACTION_ID,
            combo: COCKPIT_DEFAULT_KEYBINDING,
          }),
        );
        cleanups.push(
          client.addKeybinding({
            action: COCKPIT_OPEN_BRIEF_ACTION_ID,
            combo: COCKPIT_BRIEF_KEYBINDING,
          }),
        );
      }

      cleanups.push(
        client.addCommandCenterItem({
          id: "cockpit-toggle-sidebar-cmd",
          action: COCKPIT_TOGGLE_SIDEBAR_ACTION_ID,
          keywords: ["驾驶舱", "分诊", "cockpit", "triage", "sidebar"],
        }),
      );
      cleanups.push(
        client.addCommandCenterItem({
          id: "cockpit-next-urgent-cmd",
          action: COCKPIT_NEXT_URGENT_ACTION_ID,
          keywords: ["驾驶舱", "待决策", "审批", "cockpit", "urgent"],
        }),
      );
      cleanups.push(
        client.addCommandCenterItem({
          id: "cockpit-open-brief-cmd",
          action: COCKPIT_OPEN_BRIEF_ACTION_ID,
          keywords: ["驾驶舱", "简报", "cockpit", "brief", "explorer"],
        }),
      );
    } else {
      cleanups.push(
        client.addCommandCenterItem({
          id: "cockpit-toggle-sidebar-cmd",
          title: "工作台：驾驶舱 — 切换左侧分诊视图",
          icon: "Radar",
          context: "global",
          onSelect: toggleSidebar,
        }),
      );
      cleanups.push(
        client.addCommandCenterItem({
          id: "cockpit-open-brief-cmd",
          title: "工作台：驾驶舱 — 打开右侧决策简报",
          icon: "PanelRightOpen",
          context: "workspace",
          onSelect: openBrief,
        }),
      );
    }

    cleanups.push(
      client.addCommandCenterItem({
        id: "cockpit-open-settings-cmd",
        title: "工作台：驾驶舱 — 打开配置",
        icon: "Settings",
        context: "global",
        keywords: ["驾驶舱", "配置", "cockpit", "settings"],
        onSelect({ openSettings }) {
          openSettings(COCKPIT_SETTINGS_ID);
        },
      }),
    );

    // 7. Route Cockpit notifications to the target agent & reveal brief panel
    if (typeof client.onNotificationOpen === "function") {
      cleanups.push(
        client.onNotificationOpen((context) => {
          if (stopped) return;
          const data = context.event.data;
          if (!data || data.feature !== "cockpit-workbench") return;
          const agentId = typeof data.agentId === "string" ? data.agentId : null;
          if (!agentId) return;
          const node = rosterBus.getSnapshot().agents.find((a) => a.id === agentId);
          if (node?.workspaceId) {
            try {
              const wsLayout = client.workspaceLayout(node.workspaceId);
              wsLayout.open(
                { panelId: "paseo/agent", params: { agentId } },
                { placement: { type: "focused" }, intent: "reveal" },
              );
              wsLayout.open(
                { panelId: COCKPIT_BRIEF_PANEL_ID },
                { placement: { type: "explorer" }, intent: "reveal" },
              );
            } catch {
              // ignore
            }
          }
          context.navigation.openAgent({
            agentId,
            serverId: store.getState().installationHostId ?? undefined,
          });
        }),
      );
    }
  } catch (error) {
    stopped = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        void cleanups[i]!();
      } catch {
        // continue rollback
      }
    }
    store.reset();
    rosterBus.clear();
    throw error;
  }

  let cleaned = false;
  return async () => {
    if (cleaned) return;
    cleaned = true;
    stopped = true;
    const errors: unknown[] = [];
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        await cleanups[i]!();
      } catch (error) {
        errors.push(error);
      }
    }
    store.reset();
    rosterBus.clear();
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Cockpit client cleanup failed");
  };
}
