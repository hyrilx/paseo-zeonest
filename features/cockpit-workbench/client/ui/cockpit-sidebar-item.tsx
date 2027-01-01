import {
  useSettings,
  type PluginClientContext,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useEffect, useId, useMemo, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  COCKPIT_SIDEBAR_VIEW_ID,
  cockpitPreferences,
  defaultCockpitPreferences,
} from "../../shared/settings";
import {
  DEFAULT_COCKPIT_FILTER,
  buildCockpitTriage,
} from "../../shared/triage";
import type { CockpitClientStore } from "../cockpit-store";
import { SingleHostRosterCollector, useRosterSnapshot, type RosterBus } from "../roster";
import { buildCockpitPalette } from "./cockpit-theme";

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    borderWidth: 1,
  },
  dot: {
    width: 5,
    height: 5,
    borderRadius: 3,
  },
  count: {
    fontWeight: "600",
  },
});

export function createCockpitSidebarItem({
  client,
  store,
  rosterBus,
}: {
  client: PluginClientContext;
  store: CockpitClientStore;
  rosterBus: RosterBus;
}) {
  return function CockpitSidebarItem(props: PluginSidebarItemProps) {
    const { theme, host } = props;
    const p = useMemo(() => buildCockpitPalette(theme), [theme]);
    const collectorId = useId();

    const settingsState = useSettings(cockpitPreferences);
    const preferences =
      settingsState.status === "ready" ? settingsState.values : defaultCockpitPreferences;

    const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
    const roster = useRosterSnapshot(rosterBus);

    useEffect(() => {
      store.setInstallationHostId(host.id);
      return store.registerRosterCollectorCandidate(collectorId);
    }, [host.id, collectorId]);

    useEffect(() => {
      if (settingsState.status === "ready") {
        store.setPreferences(settingsState.values);
      }
    }, [settingsState]);

    const counts = useMemo(
      () =>
        buildCockpitTriage({
          agents: roster.agents,
          workspaces: roster.workspaces,
          projects: roster.projects,
          ledgers: state.watch.ledgers,
          preferences,
          now: Date.now(),
          filter: DEFAULT_COCKPIT_FILTER,
        }).counts,
      [roster, state.watch.ledgers, preferences],
    );

    const badgeTone =
      counts.decision > 0
        ? p.warning
        : counts.alert > 0
          ? p.danger
          : counts.review > 0
            ? p.accent
            : null;
    const badgeCount = counts.urgent > 0 ? counts.urgent : counts.review;

    return (
      <>
        {state.rosterCollectorOwnerId === collectorId ? (
          <SingleHostRosterCollector hostId={host.id} bus={rosterBus} />
        ) : null}
        <SidebarRow
          icon="Radar"
          label="工作台：驾驶舱"
          active={state.sidebarViewActive}
          onPress={() => {
            void client.sidebarView.toggle(COCKPIT_SIDEBAR_VIEW_ID);
          }}
          trailing={
            badgeTone && badgeCount > 0 ? (
              <View
                style={[
                  styles.badge,
                  { borderColor: badgeTone, backgroundColor: p.surface1 },
                ]}
              >
                <View style={[styles.dot, { backgroundColor: badgeTone }]} />
                <Text style={[styles.count, { color: badgeTone, fontSize: p.fontSm }]}>
                  {badgeCount}
                </Text>
              </View>
            ) : undefined
          }
        />
      </>
    );
  };
}
